import { Inject, Injectable } from "@nestjs/common";
import { Permission, Role, authorize, requiresAudit } from "@a1/core";
import { DB, Db, all } from "../db/db";
import { AuthUser } from "./auth";

const SECRET_KEYS = /passw|otp|secret|token|hash|pin$|api_?key/i;

/** Remove anything secret-looking from a snapshot before it reaches the log. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.test(k) ? "[redacted]" : redact(v)]));
  }
  return value;
}

@Injectable()
export class AuditService {
  constructor(@Inject(DB) private db: Db) {}

  /**
   * Record an admin/money/licence/content-approval action. `actorRole` is the
   * role that actually grants the permission (so the entry is truthful).
   */
  async record(
    actor: AuthUser,
    permission: Permission,
    target: { type: string; id: string },
    snapshot: { before?: unknown; after?: unknown } = {},
    ip?: string,
    db: Db = this.db,
  ): Promise<void> {
    const grant = actor.roles.find((r) => r.verified && authorize(r.role, permission));
    if (!grant) throw new Error(`Actor ${actor.id} may not perform ${permission}`);
    await db.query(
      `INSERT INTO audit_log (actor_id, actor_role, permission, target_type, target_id, before, after, ip)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)`,
      [
        actor.id,
        grant.role satisfies Role,
        permission,
        target.type,
        target.id,
        snapshot.before === undefined ? null : JSON.stringify(redact(snapshot.before)),
        snapshot.after === undefined ? null : JSON.stringify(redact(snapshot.after)),
        ip && /^[\d.:a-fA-F]+$/.test(ip) ? ip : null,
      ],
    );
  }

  /** Record only when the permission is one the policy says must be audited. */
  async recordIfRequired(actor: AuthUser, permission: Permission, target: { type: string; id: string }, snapshot?: { before?: unknown; after?: unknown }, ip?: string, db?: Db) {
    if (requiresAudit(permission)) await this.record(actor, permission, target, snapshot, ip, db);
  }

  async list(opts: { limit?: number; permission?: string; targetType?: string } = {}) {
    const params: unknown[] = [];
    const conds: string[] = [];
    if (opts.permission) {
      params.push(opts.permission);
      conds.push(`permission = $${params.length}`);
    }
    if (opts.targetType) {
      params.push(opts.targetType);
      conds.push(`target_type = $${params.length}`);
    }
    params.push(Math.min(opts.limit ?? 50, 200));
    return all<{ at: Date; actor_id: string; actor_role: string; permission: string; target_type: string; target_id: string; before: unknown; after: unknown }>(
      this.db,
      `SELECT at, actor_id, actor_role, permission, target_type, target_id, before, after
       FROM audit_log ${conds.length ? "WHERE " + conds.join(" AND ") : ""}
       ORDER BY at DESC LIMIT $${params.length}`,
      params,
    ).then((rows) =>
      rows.map((r) => ({
        at: r.at,
        actorId: r.actor_id,
        actorRole: r.actor_role,
        permission: r.permission,
        targetType: r.target_type,
        targetId: r.target_id,
        before: r.before,
        after: r.after,
      })),
    );
  }
}
