import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestEnv, bearer, createTestEnv, makeStaff, registerStudent } from "./helpers";

let env: TestEnv;
beforeAll(async () => {
  env = await createTestEnv();
}, 120_000);
afterAll(() => env.close());

describe("support search, session revoke and audit log (R1.13)", () => {
  it("a platform admin can find a student by nickname and sign them out everywhere", async () => {
    const admin = await makeStaff(env, "platform_admin");
    const student = await registerStudent(env, { nickname: `FindMe${Date.now().toString().slice(-6)}` });
    const found = await env.api().get("/admin/users").query({ q: student.nickname }).set(bearer(admin)).expect(200);
    const row = (found.body as Array<{ id: string; nickname: string; phone: string | null }>).find((u) => u.id === student.id);
    expect(row?.nickname).toBe(student.nickname);
    expect(row?.phone).toMatch(/\*\*\*/);

    await env.api().post(`/admin/users/${student.id}/revoke-sessions`).set(bearer(admin)).send({ reason: "Lost phone, asked to sign out." }).expect(200);
    await env.api().post("/auth/refresh").send({ refreshToken: student.refreshToken }).expect(401);

    const log = await env.api().get("/admin/audit-log").query({ targetType: "user", limit: 20 }).set(bearer(admin)).expect(200);
    expect((log.body as Array<{ targetId: string; permission: string }>).some((e) => e.targetId === student.id && e.permission === "admin:users:support")).toBe(true);
  });

  it("a student cannot search users or read the audit log", async () => {
    const student = await registerStudent(env);
    await env.api().get("/admin/users").query({ q: "ab" }).set(bearer(student)).expect(403);
    await env.api().get("/admin/audit-log").set(bearer(student)).expect(403);
  });
});
