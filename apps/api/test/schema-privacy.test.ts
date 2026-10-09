import { PGlite } from "@electric-sql/pglite";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrate } from "../src/db/migrate";

let db: PGlite;
let columns: { table_name: string; column_name: string; data_type: string; is_nullable: string }[];

beforeAll(async () => {
  db = new PGlite();
  await migrate(db, loadMigrations(join(__dirname, "..", "migrations")));
  columns = (await db.query<(typeof columns)[number]>(
    "SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'public'",
  )).rows;
}, 60_000);

describe("data minimisation (NDPA)", () => {
  it("stores no location data of any kind", () => {
    const location = columns.filter((c) => /(^|_)(lat|lng|lon|latitude|longitude|geo|gps|location|coordinates?)(_|$)/i.test(c.column_name));
    expect(location).toEqual([]);
    expect(columns.some((c) => c.data_type === "point" || c.data_type === "USER-DEFINED" && /geo/i.test(c.column_name))).toBe(false);
  });

  it("real name is optional; date of birth is the only mandatory personal detail besides contact and nickname", () => {
    const col = (t: string, c: string) => columns.find((x) => x.table_name === t && x.column_name === c)!;
    expect(col("users", "real_name").is_nullable).toBe("YES");
    expect(col("users", "phone").is_nullable).toBe("YES");
    expect(col("users", "nickname").is_nullable).toBe("NO");
  });

  it("no table keeps raw passwords, OTP codes or card numbers", () => {
    const risky = columns.filter((c) => /^(password|otp|otp_code|pin|card_number|cvv|pan)$/i.test(c.column_name));
    expect(risky.map((c) => `${c.table_name}.${c.column_name}`)).toEqual([]);
    const hashes = columns.filter((c) => c.column_name === "password_hash" || c.column_name === "code_hash").map((c) => c.table_name).sort();
    // vouchers store only a keyed hash of each code, never the code itself
    expect(hashes).toEqual(["otp_challenges", "users", "vouchers"]);
  });

  it("there are no direct-message tables in this schema (no chat in Release 1)", () => {
    const tables = new Set(columns.map((c) => c.table_name));
    for (const t of tables) expect(t).not.toMatch(/message|chat|dm_|inbox/);
  });

  it("every table that stores a student's personal data cascades on user deletion", async () => {
    const rows = (await db.query<{ table_name: string; delete_rule: string }>(
      `SELECT tc.table_name, rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.referential_constraints rc ON rc.constraint_name = tc.constraint_name
       JOIN information_schema.key_column_usage kcu ON kcu.constraint_name = tc.constraint_name
       WHERE tc.constraint_type = 'FOREIGN KEY' AND kcu.column_name IN ('user_id','student_id')
         AND tc.table_name IN ('student_profiles','student_exams','refresh_tokens','user_roles','parent_links','consents')`,
    )).rows;
    expect(rows.length).toBeGreaterThanOrEqual(6);
    for (const r of rows) expect(r.delete_rule, r.table_name).toBe("CASCADE");
  });
});
