import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Minimal forward-only SQL migration runner. Works with any driver through the
 * small `SqlExecutor` interface (node-postgres in production, PGlite in tests).
 * Each file runs in its own transaction and is recorded with a checksum, so an
 * already-applied migration that was edited afterwards is detected and refused.
 */
export interface SqlExecutor {
  /** Run one or more statements without parameters. */
  exec(sql: string): Promise<unknown>;
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

export function loadMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d{3}_.+\.sql$/.test(f))
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name), "utf8");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

export async function migrate(db: SqlExecutor, migrations: MigrationFile[]): Promise<string[]> {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Map((await db.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migrations")).rows.map((r) => [r.name, r.checksum]));
  const applied: string[] = [];
  for (const m of migrations) {
    const existing = done.get(m.name);
    if (existing) {
      if (existing !== m.checksum) throw new Error(`Migration ${m.name} was changed after it was applied. Add a new migration instead.`);
      continue;
    }
    try {
      await db.exec(`BEGIN;\n${m.sql}\nINSERT INTO schema_migrations (name, checksum) VALUES ('${m.name.replace(/'/g, "''")}', '${m.checksum}');\nCOMMIT;`);
    } catch (e) {
      await db.exec("ROLLBACK").catch(() => undefined);
      throw new Error(`Migration ${m.name} failed: ${(e as Error).message}`);
    }
    applied.push(m.name);
  }
  return applied;
}
