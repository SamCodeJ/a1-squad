import { BadRequestException, HttpException } from "@nestjs/common";
import { ZodType } from "zod";

/** Machine-readable error; messages are safe to show to students (plain, kind, no blame). */
export function fail(status: number, error: string, message?: string, extra?: Record<string, unknown>): never {
  throw new HttpException({ error, message, ...extra }, status);
}

export const badRequest = (error: string, message?: string, extra?: Record<string, unknown>) => fail(400, error, message, extra);
export const conflict = (error: string, message?: string, extra?: Record<string, unknown>) => fail(409, error, message, extra);
export const notFound = (what = "not_found") => fail(404, what);
export const forbidden = (message?: string) => fail(403, "forbidden", message);

/** Validate untrusted input with zod; unknown keys are stripped. */
export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) {
    throw new BadRequestException({
      error: "validation_failed",
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

/** Postgres unique violation? */
export function isUniqueViolation(e: unknown, constraintHint?: string): boolean {
  const err = e as { code?: string; constraint?: string; message?: string };
  if (err?.code !== "23505") return false;
  return !constraintHint || (err.constraint ?? err.message ?? "").includes(constraintHint);
}
