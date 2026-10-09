import { CanActivate, ExecutionContext, HttpException, Inject, Injectable, SetMetadata, createParamDecorator } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { Permission, RATE_LIMITS, RateLimitKey, Role, authorize, checkRateLimit } from "@a1/core";
import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { DB, Db, all, one } from "../db/db";
import { AppConfig, CLOCK, CONFIG, Clock } from "./platform";

export interface RoleGrant {
  role: Role;
  schoolId: string | null;
  verified: boolean;
}

export interface AuthUser {
  id: string;
  nickname: string;
  status: "active" | "pending_consent" | "suspended" | "deleted";
  dateOfBirth: Date | null;
  roles: RoleGrant[];
}

export const IS_PUBLIC = "isPublic";
export const PERMISSION = "permission";
export const RATE_KEY = "rateKey";
/** Route needs no login. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route needs this permission via the RBAC matrix (deny by default). */
export const Authorize = (p: Permission) => SetMetadata(PERMISSION, p);
/** Route is rate-limited with the named rule from core. */
export const RateLimited = (k: RateLimitKey) => SetMetadata(RATE_KEY, k);
/** Route needs any logged-in user and no specific permission (e.g. /me). */
export const AnyUser = () => SetMetadata(PERMISSION, "any");

export const CurrentUser = createParamDecorator((_d: unknown, ctx: ExecutionContext): AuthUser => ctx.switchToHttp().getRequest().user);

/** Does this user hold `permission` through any VERIFIED role? */
export function userCan(user: AuthUser, permission: Permission): boolean {
  return user.roles.some((r) => r.verified && authorize(r.role, permission));
}
export function hasRole(user: AuthUser, role: Role): boolean {
  return user.roles.some((r) => r.role === role && r.verified);
}
export function schoolIdsFor(user: AuthUser, role: Role): string[] {
  return user.roles.filter((r) => r.role === role && r.verified && r.schoolId).map((r) => r.schoolId!);
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

@Injectable()
export class TokenService {
  constructor(
    @Inject(CONFIG) private cfg: AppConfig,
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
  ) {}

  signAccess(userId: string): string {
    return jwt.sign({ sub: userId }, this.cfg.JWT_ACCESS_SECRET, { expiresIn: this.cfg.ACCESS_TOKEN_TTL_SECONDS, algorithm: "HS256" });
  }

  verifyAccess(token: string): string | null {
    try {
      const p = jwt.verify(token, this.cfg.JWT_ACCESS_SECRET, { algorithms: ["HS256"] }) as { sub?: string };
      return p.sub ?? null;
    } catch {
      return null;
    }
  }

  async issue(userId: string, device?: string) {
    const refresh = randomBytes(32).toString("base64url");
    const expires = new Date(this.clock.now().getTime() + this.cfg.REFRESH_TOKEN_TTL_DAYS * 86_400_000);
    await this.db.query("INSERT INTO refresh_tokens (user_id, token_hash, device, expires_at) VALUES ($1,$2,$3,$4)", [userId, sha256(refresh), device ?? null, expires]);
    return { accessToken: this.signAccess(userId), refreshToken: refresh, expiresIn: this.cfg.ACCESS_TOKEN_TTL_SECONDS };
  }

  /** Rotation: a refresh token works once; reuse of a revoked one revokes every token of that user. */
  async refresh(refreshToken: string) {
    const row = await one<{ id: string; user_id: string; revoked_at: Date | null; expires_at: Date }>(
      this.db,
      "SELECT id, user_id, revoked_at, expires_at FROM refresh_tokens WHERE token_hash = $1",
      [sha256(refreshToken)],
    );
    if (!row) return null;
    if (row.revoked_at) {
      await this.db.query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [row.user_id]);
      return null;
    }
    if (row.expires_at <= this.clock.now()) return null;
    await this.db.query("UPDATE refresh_tokens SET revoked_at = now() WHERE id = $1", [row.id]);
    return this.issue(row.user_id);
  }

  async revoke(refreshToken: string) {
    await this.db.query("UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL", [sha256(refreshToken)]);
  }
}

@Injectable()
export class UserLoader {
  constructor(@Inject(DB) private db: Db) {}
  async load(id: string): Promise<AuthUser | null> {
    const u = await one<{ id: string; nickname: string; status: AuthUser["status"]; date_of_birth: Date | null }>(
      this.db,
      "SELECT id, nickname, status, date_of_birth FROM users WHERE id = $1 AND deleted_at IS NULL",
      [id],
    );
    if (!u) return null;
    const roles = await all<{ role: Role; school_id: string | null; verified_at: Date | null }>(this.db, "SELECT role, school_id, verified_at FROM user_roles WHERE user_id = $1", [id]);
    return {
      id: u.id,
      nickname: u.nickname,
      status: u.status,
      dateOfBirth: u.date_of_birth,
      roles: roles.map((r) => ({ role: r.role, schoolId: r.school_id, verified: r.verified_at !== null })),
    };
  }
}

/** In-memory store; swap for Redis (sorted sets) in production. */
export class RateStore {
  private hits = new Map<string, number[]>();
  hit(key: string, nowMs: number, rule: { limit: number; windowMs: number }) {
    const d = checkRateLimit(this.hits.get(key) ?? [], nowMs, rule);
    this.hits.set(key, d.hits);
    return d;
  }
  reset() {
    this.hits.clear();
  }
}
export const RATE_STORE = Symbol("RATE_STORE");

/** One global guard: rate limit, then authenticate, then authorise. Deny by default. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private reflector: Reflector,
    @Inject(TokenService) private tokens: TokenService,
    @Inject(UserLoader) private users: UserLoader,
    @Inject(RATE_STORE) private store: RateStore,
    @Inject(CLOCK) private clock: Clock,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    const req = ctx.switchToHttp().getRequest();
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets);
    const permission = this.reflector.getAllAndOverride<Permission | "any" | undefined>(PERMISSION, targets);
    const rateKey = this.reflector.getAllAndOverride<RateLimitKey | undefined>(RATE_KEY, targets) ?? "api_default";

    const bearer = /^Bearer (.+)$/.exec(req.headers?.authorization ?? "")?.[1];
    const userId = bearer ? this.tokens.verifyAccess(bearer) : null;

    // rate limit per route class, by user when known, else by IP
    const ident = userId ?? req.ip ?? "anon";
    const decision = this.store.hit(`${rateKey}:${ident}:${req.route?.path ?? req.path}`, this.clock.now().getTime(), RATE_LIMITS[rateKey]);
    if (!decision.allowed) {
      throw new HttpException({ error: "rate_limited", retryAfterSeconds: Math.ceil(decision.retryAfterMs / 1000) }, 429);
    }

    if (isPublic) {
      if (userId) req.user = await this.users.load(userId);
      return true;
    }
    if (!userId) throw new HttpException({ error: "unauthorised" }, 401);
    const user = await this.users.load(userId);
    if (!user || user.status === "suspended" || user.status === "deleted") throw new HttpException({ error: "unauthorised" }, 401);
    req.user = user;

    if (!permission) throw new HttpException({ error: "forbidden", detail: "route declares no permission" }, 403); // deny by default
    if (permission !== "any" && !userCan(user, permission)) throw new HttpException({ error: "forbidden" }, 403);
    return true;
  }
}
