import type { SqlExecutor } from "./migrate";

/**
 * Database handle used by every service. Services never import a driver:
 * production passes a `pg` pool, tests pass PGlite (a real in-process Postgres).
 */
export interface Db extends SqlExecutor {
  /** Run `fn` in a transaction; commits on success, rolls back on throw. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
}

export const DB = Symbol("DB");

type Queryable = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec?(sql: string): Promise<unknown>;
};

/** PGlite adapter (tests and local one-command start). */
export function fromPglite(pg: {
  query: Queryable["query"];
  exec(sql: string): Promise<unknown>;
  transaction<T>(fn: (tx: { query: Queryable["query"]; exec(sql: string): Promise<unknown> }) => Promise<T>): Promise<T>;
}): Db {
  const wrap = (q: { query: Queryable["query"]; exec(sql: string): Promise<unknown> }, inTx: boolean): Db => ({
    query: (sql, params) => q.query(sql, params) as never,
    exec: (sql) => q.exec(sql),
    tx: (fn) => (inTx ? fn(wrap(q, true)) : pg.transaction((t) => fn(wrap(t, true)))),
  });
  return wrap(pg, false);
}

/** node-postgres adapter (production). */
export function fromPgPool(pool: {
  query: Queryable["query"];
  connect(): Promise<{ query: Queryable["query"]; release(): void }>;
}): Db {
  const wrapClient = (c: { query: Queryable["query"] }, inTx: boolean): Db => ({
    query: (sql, params) => c.query(sql, params) as never,
    exec: (sql) => c.query(sql),
    tx: (fn) => (inTx ? fn(wrapClient(c, true)) : Promise.reject(new Error("unreachable"))),
  });
  return {
    query: (sql, params) => pool.query(sql, params) as never,
    exec: (sql) => pool.query(sql),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrapClient(client, true));
        await client.query("COMMIT");
        return result;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

export async function one<T>(db: Db, sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await db.query<T>(sql, params)).rows[0];
}

export async function all<T>(db: Db, sql: string, params: unknown[] = []): Promise<T[]> {
  return (await db.query<T>(sql, params)).rows;
}
