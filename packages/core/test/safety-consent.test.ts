import { describe, expect, it } from "vitest";
import {
  ConsentError,
  ConsentRecord,
  GroupMembership,
  Messenger,
  ResultsSubject,
  StudentProfile,
  Viewer,
  canDirectMessage,
  canProcessStudentData,
  canRequestDataAction,
  canViewResults,
  checkUserText,
  createConsent,
  dataRequestDueBy,
  isMinor,
  publicIdentity,
  validateNickname,
  withdrawConsent,
} from "../src";

describe("user-generated text filter", () => {
  it.each(["Squad Alpha", "A1 Chasers", "Tunde", "Ibadan Warriors 2027", "Maths Kings", "Class of 2027!", "Pass mark 70%"])("allows clean text: %s", (t) => {
    expect(checkUserText(t)).toEqual({ ok: true, violations: [] });
  });

  it.each([
    "08031234567",
    "0803 123 4567",
    "0803-123-4567",
    "+234 803 123 4567",
    "+2348031234567",
    "call 0 8 0 3 1 2 3 4 5 6 7",
    "my number is 7031234567 ok",
    "zero eight zero three one two three four five six seven",
  ])("blocks phone numbers: %s", (t) => {
    expect(checkUserText(t).violations).toContain("phone_number");
  });

  it.each(["@tunde_pro", "find me on whatsapp", "Insta: tunde", "add me on snapchat", "dm me", "t.me/abc", "tiktok"])("blocks social handles/contact prompts: %s", (t) => {
    expect(checkUserText(t).ok).toBe(false);
  });

  it("blocks urls and emails", () => {
    expect(checkUserText("see www.example.com").violations).toContain("url");
    expect(checkUserText("https://x.ng/abc").violations).toContain("url");
    expect(checkUserText("tunde@gmail.com").violations).toContain("email");
    expect(checkUserText("tunde at gmail dot com").violations).toContain("email");
  });

  it.each(["fuck you", "SH1T", "f.u.c.k", "f u c k", "fuuuuck", "sh!t", "b1tch", "$hit", "shit123"])("blocks profanity incl. obfuscation: %s", (t) => {
    expect(checkUserText(t).violations).toContain("profanity");
  });

  it("does not flag innocent words that merely contain a blocked substring (Scunthorpe problem)", () => {
    for (const t of ["Class assignment", "Scunthorpe", "Dickson", "Shiitake", "Assist", "Therapist"]) {
      expect(checkUserText(t).violations).not.toContain("profanity");
    }
  });

  it("uses the moderator-managed blocklist when supplied", () => {
    expect(checkUserText("kakashi", ["kakashi"]).violations).toContain("profanity");
    expect(checkUserText("fuck", []).ok).toBe(true);
  });

  it("validates nicknames", () => {
    expect(validateNickname("Tunde").ok).toBe(true);
    expect(validateNickname("ab").ok).toBe(false);
    expect(validateNickname("x".repeat(21)).ok).toBe(false);
    expect(validateNickname("call_08031234567").ok).toBe(false);
  });
});

describe("what is shown publicly", () => {
  const p: StudentProfile = {
    nickname: "SquadTunde",
    firstName: "Tunde",
    fullName: "Tunde Adeyemi",
    schoolName: "Government College Ibadan",
    photoUrl: "https://cdn/photo.jpg",
    schoolVisibilityOptIn: false,
  };

  it("public surfaces show only the nickname, else the first name", () => {
    expect(publicIdentity(p, "public")).toEqual({ name: "SquadTunde" });
    expect(publicIdentity({ ...p, nickname: null }, "public")).toEqual({ name: "Tunde" });
    expect(publicIdentity({ ...p, nickname: null, firstName: "Tunde Olamide" }, "public")).toEqual({ name: "Tunde" });
  });

  it("opting in does NOT reveal anything on public surfaces", () => {
    expect(publicIdentity({ ...p, schoolVisibilityOptIn: true }, "public")).toEqual({ name: "SquadTunde" });
  });

  it("school-only scope without opt-in still shows nickname only", () => {
    expect(publicIdentity(p, "school_only")).toEqual({ name: "SquadTunde" });
  });

  it("full name / photo appear only with opt-in AND school-only scope", () => {
    expect(publicIdentity({ ...p, schoolVisibilityOptIn: true }, "school_only")).toMatchObject({ name: "Tunde Adeyemi", photoUrl: "https://cdn/photo.jpg" });
  });
});

describe("messaging: no strangers, ever", () => {
  const g = (groupId: string, kind: GroupMembership["kind"], active = true): GroupMembership => ({ groupId, kind, active });
  const user = (id: string, groups: GroupMembership[], blocked: string[] = []): Messenger => ({ id, groups, blockedUserIds: blocked });

  it("strangers cannot message each other", () => {
    expect(canDirectMessage(user("a", []), user("b", []))).toEqual({ allowed: false, reason: "no_shared_private_group" });
  });
  it("same school class => allowed", () => {
    expect(canDirectMessage(user("a", [g("c1", "school_class")]), user("b", [g("c1", "school_class")]))).toEqual({ allowed: true, viaGroupId: "c1" });
  });
  it("same invite-only group they joined => allowed", () => {
    expect(canDirectMessage(user("a", [g("x", "invite_only")]), user("b", [g("x", "invite_only")])).allowed).toBe(true);
  });
  it("sharing only a PUBLIC group is not enough", () => {
    expect(canDirectMessage(user("a", [g("pub", "public")]), user("b", [g("pub", "public")])).allowed).toBe(false);
  });
  it("different groups of the same school do not connect people", () => {
    expect(canDirectMessage(user("a", [g("c1", "school_class")]), user("b", [g("c2", "school_class")])).allowed).toBe(false);
  });
  it("left or removed members cannot message", () => {
    expect(canDirectMessage(user("a", [g("c1", "school_class", false)]), user("b", [g("c1", "school_class")])).allowed).toBe(false);
  });
  it("blocking works in both directions and you cannot message yourself", () => {
    const a = user("a", [g("c1", "school_class")], ["b"]);
    const b = user("b", [g("c1", "school_class")]);
    expect(canDirectMessage(a, b)).toEqual({ allowed: false, reason: "blocked" });
    expect(canDirectMessage(b, a)).toEqual({ allowed: false, reason: "blocked" });
    expect(canDirectMessage(b, b)).toEqual({ allowed: false, reason: "self" });
  });
});

describe("consent (NDPA)", () => {
  const NOW = new Date("2027-03-10T10:00:00Z");
  const child = { id: "stu-1", dateOfBirth: new Date("2011-06-15T00:00:00Z") }; // 15
  const adult = { id: "stu-2", dateOfBirth: new Date("2005-01-01T00:00:00Z") }; // 22
  const mk = (student: { id: string; dateOfBirth: Date }, over: Partial<Parameters<typeof createConsent>[0]> = {}): ConsentRecord =>
    createConsent({
      id: "c1",
      studentId: student.id,
      purpose: "account_processing",
      grantedBy: "parent",
      grantedByRef: "parent-1",
      method: "otp_sms",
      policyVersion: "2027-01",
      grantedAt: new Date("2027-03-01T10:00:00Z"),
      studentDateOfBirth: student.dateOfBirth,
      ...over,
    });

  it("under 18 is a child", () => {
    expect(isMinor(child.dateOfBirth, NOW)).toBe(true);
    expect(isMinor(adult.dateOfBirth, NOW)).toBe(false);
    expect(isMinor(new Date("2009-03-11T00:00:00Z"), NOW)).toBe(true); // turns 18 tomorrow
    expect(isMinor(new Date("2009-03-10T00:00:00Z"), NOW)).toBe(false); // turned 18 today
  });

  it("no processing for a child without consent", () => {
    expect(canProcessStudentData(child, [], NOW)).toBe(false);
  });

  it("parent or school consent unlocks processing for a child", () => {
    expect(canProcessStudentData(child, [mk(child)], NOW)).toBe(true);
    expect(canProcessStudentData(child, [mk(child, { grantedBy: "school", method: "school_bulk_agreement", grantedByRef: "school-1" })], NOW)).toBe(true);
  });

  it("a child cannot consent for themselves", () => {
    expect(() => mk(child, { grantedBy: "self" })).toThrow(ConsentError);
  });

  it("an adult can consent for themselves", () => {
    expect(canProcessStudentData(adult, [mk(adult, { grantedBy: "self", grantedByRef: "stu-2" })], NOW)).toBe(true);
  });

  it("records when, how, by whom and which policy version; requires a version", () => {
    const c = mk(child);
    expect(c).toMatchObject({ method: "otp_sms", grantedByRef: "parent-1", policyVersion: "2027-01", withdrawnAt: null });
    expect(c.grantedAt).toBeInstanceOf(Date);
    expect(() => mk(child, { policyVersion: "" })).toThrow(ConsentError);
  });

  it("withdrawal stops processing", () => {
    const withdrawn = withdrawConsent(mk(child), NOW);
    expect(withdrawn.withdrawnAt).toEqual(NOW);
    expect(canProcessStudentData(child, [withdrawn], NOW)).toBe(false);
  });

  it("a consent that is not yet effective does not count", () => {
    expect(canProcessStudentData(child, [mk(child, { grantedAt: new Date("2027-04-01T00:00:00Z") })], NOW)).toBe(false);
  });

  it("consent is per purpose", () => {
    expect(canProcessStudentData(child, [mk(child, { purpose: "marketing" })], NOW)).toBe(false);
  });

  it("data requests are due within the configured period", () => {
    expect(dataRequestDueBy(new Date("2027-03-01T00:00:00Z")).toISOString()).toBe("2027-03-31T00:00:00.000Z");
  });

  it("only the student or a linked parent can request export/deletion", () => {
    const parent: Viewer = { userId: "p1", role: "parent", linkedStudentIds: ["stu-1"] };
    expect(canRequestDataAction({ userId: "stu-1", role: "student" }, "stu-1")).toBe(true);
    expect(canRequestDataAction(parent, "stu-1")).toBe(true);
    expect(canRequestDataAction(parent, "stu-9")).toBe(false);
    expect(canRequestDataAction({ userId: "t1", role: "teacher", schoolId: "sc1" }, "stu-1")).toBe(false);
  });
});

describe("who may see exam results", () => {
  const NOW = new Date("2027-03-10T10:00:00Z");
  const student: ResultsSubject = { id: "stu-1", dateOfBirth: new Date("2011-06-15T00:00:00Z"), schoolId: "sc1", underSchoolLicence: true };
  const schoolConsent = createConsent({
    id: "c2",
    studentId: "stu-1",
    purpose: "school_data_sharing",
    grantedBy: "parent",
    grantedByRef: "p1",
    method: "in_app_parent_account",
    policyVersion: "v1",
    grantedAt: new Date("2027-02-01T00:00:00Z"),
    studentDateOfBirth: student.dateOfBirth,
  });
  const teacher: Viewer = { userId: "t1", role: "teacher", schoolId: "sc1", classStudentIds: ["stu-1"] };
  const admin: Viewer = { userId: "a1", role: "school_admin", schoolId: "sc1" };

  it("the student sees their own results, not anyone else's", () => {
    expect(canViewResults({ userId: "stu-1", role: "student" }, student, [], NOW)).toBe(true);
    expect(canViewResults({ userId: "stu-2", role: "student", schoolId: "sc1" }, student, [schoolConsent], NOW)).toBe(false);
  });

  it("only linked parents", () => {
    expect(canViewResults({ userId: "p1", role: "parent", linkedStudentIds: ["stu-1"] }, student, [], NOW)).toBe(true);
    expect(canViewResults({ userId: "p2", role: "parent", linkedStudentIds: ["stu-7"] }, student, [], NOW)).toBe(false);
  });

  it("school staff need: same school + school licence + consent (+ teacher teaches the student)", () => {
    expect(canViewResults(teacher, student, [schoolConsent], NOW)).toBe(true);
    expect(canViewResults(admin, student, [schoolConsent], NOW)).toBe(true);
    expect(canViewResults(teacher, student, [], NOW)).toBe(false); // no consent
    expect(canViewResults(teacher, student, [withdrawConsent(schoolConsent, NOW)], NOW)).toBe(false); // withdrawn
    expect(canViewResults(teacher, { ...student, underSchoolLicence: false }, [schoolConsent], NOW)).toBe(false);
    expect(canViewResults({ ...teacher, schoolId: "other" }, student, [schoolConsent], NOW)).toBe(false);
    expect(canViewResults({ ...teacher, classStudentIds: [] }, student, [schoolConsent], NOW)).toBe(false); // not their class
    expect(canViewResults({ ...admin, schoolId: "other" }, student, [schoolConsent], NOW)).toBe(false);
  });

  it("platform staff, resellers and reviewers cannot see results without a time-boxed support grant", () => {
    for (const role of ["platform_admin", "reseller", "content_reviewer"] as const) {
      expect(canViewResults({ userId: "x", role }, student, [schoolConsent], NOW)).toBe(false);
    }
    const granted: Viewer = { userId: "x", role: "platform_admin", supportGrantStudentId: "stu-1", supportGrantExpiresAt: new Date("2027-03-10T12:00:00Z") };
    expect(canViewResults(granted, student, [], NOW)).toBe(true);
    expect(canViewResults({ ...granted, supportGrantExpiresAt: new Date("2027-03-10T09:00:00Z") }, student, [], NOW)).toBe(false);
    expect(canViewResults({ ...granted, supportGrantStudentId: "stu-2" }, student, [], NOW)).toBe(false);
  });
});
