/**
 * Nigeria Data Protection Act 2023 (NDPA): consent and access rules.
 * Users under 18 are children: parental or school consent comes BEFORE any
 * processing, is recorded (when, how, who, which policy version) and can be
 * withdrawn.
 */

export type ConsentPurpose = "account_processing" | "school_data_sharing" | "parent_reports" | "marketing";
export type ConsentGrantor = "self" | "parent" | "school";
export type ConsentMethod = "otp_sms" | "email_link" | "in_app_parent_account" | "signed_form" | "school_bulk_agreement" | "in_app";

export interface ConsentRecord {
  id: string;
  studentId: string;
  purpose: ConsentPurpose;
  grantedBy: ConsentGrantor;
  /** User id (or school id) of the person who consented. */
  grantedByRef: string;
  method: ConsentMethod;
  /** Version of the privacy notice the person agreed to. */
  policyVersion: string;
  grantedAt: Date;
  withdrawnAt: Date | null;
}

export const ADULT_AGE = 18;

export function ageOn(dateOfBirth: Date, on: Date): number {
  let age = on.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const m = on.getUTCMonth() - dateOfBirth.getUTCMonth();
  if (m < 0 || (m === 0 && on.getUTCDate() < dateOfBirth.getUTCDate())) age--;
  return age;
}

export function isMinor(dateOfBirth: Date, now: Date): boolean {
  return ageOn(dateOfBirth, now) < ADULT_AGE;
}

export class ConsentError extends Error {}

export function createConsent(input: Omit<ConsentRecord, "withdrawnAt"> & { studentDateOfBirth: Date }): ConsentRecord {
  const { studentDateOfBirth, ...record } = input;
  if (!record.policyVersion) throw new ConsentError("Consent must reference a policy version");
  if (record.grantedBy === "self" && isMinor(studentDateOfBirth, record.grantedAt)) {
    throw new ConsentError("A child cannot give their own consent; a parent/guardian or school must");
  }
  return { ...record, withdrawnAt: null };
}

export function withdrawConsent(record: ConsentRecord, at: Date): ConsentRecord {
  if (record.withdrawnAt) return record;
  return { ...record, withdrawnAt: at };
}

/** Is there a currently valid consent for this purpose? Minors need parent/school consent. */
export function hasValidConsent(
  student: { id: string; dateOfBirth: Date },
  consents: ConsentRecord[],
  purpose: ConsentPurpose,
  now: Date,
): boolean {
  const minor = isMinor(student.dateOfBirth, now);
  return consents.some(
    (c) =>
      c.studentId === student.id &&
      c.purpose === purpose &&
      c.withdrawnAt === null &&
      c.grantedAt <= now &&
      (minor ? c.grantedBy !== "self" : true),
  );
}

/** Gate for ALL processing of a student's personal data (after registration). */
export function canProcessStudentData(student: { id: string; dateOfBirth: Date }, consents: ConsentRecord[], now: Date): boolean {
  return hasValidConsent(student, consents, "account_processing", now);
}

// ---- Who may see a student's exam results and reports ---------------------

export type ViewerRole = "student" | "parent" | "teacher" | "school_admin" | "content_reviewer" | "platform_admin" | "reseller";

export interface Viewer {
  userId: string;
  role: ViewerRole;
  schoolId?: string | null;
  /** Parent: students linked (and link confirmed) to this guardian. */
  linkedStudentIds?: string[];
  /** Teacher: students in the classes this teacher teaches. */
  classStudentIds?: string[];
  /** Platform admin: a time-boxed, logged support grant for THIS student, or nothing. */
  supportGrantStudentId?: string | null;
  supportGrantExpiresAt?: Date | null;
}

export interface ResultsSubject {
  id: string;
  dateOfBirth: Date;
  schoolId?: string | null;
  /** Under an active school licence with a seat assigned. */
  underSchoolLicence: boolean;
}

/**
 * Exam results and reports are private to: the student, linked parents, and
 * their school (only if under a school licence AND consented). Everyone else,
 * including platform staff, is denied unless a time-boxed support grant exists.
 */
export function canViewResults(viewer: Viewer, student: ResultsSubject, consents: ConsentRecord[], now: Date): boolean {
  if (viewer.role === "student") return viewer.userId === student.id;
  if (viewer.role === "parent") return !!viewer.linkedStudentIds?.includes(student.id);

  if (viewer.role === "teacher" || viewer.role === "school_admin") {
    if (!student.underSchoolLicence || !student.schoolId || viewer.schoolId !== student.schoolId) return false;
    if (!hasValidConsent(student, consents, "school_data_sharing", now)) return false;
    return viewer.role === "school_admin" || !!viewer.classStudentIds?.includes(student.id);
  }

  if (viewer.role === "platform_admin") {
    return viewer.supportGrantStudentId === student.id && !!viewer.supportGrantExpiresAt && viewer.supportGrantExpiresAt > now;
  }
  return false;
}

// ---- Data subject requests (export and deletion) ---------------------------

/** Days to respond to export/deletion requests. [CONFIRM] with counsel against NDPA/GAID timelines. */
export const DATA_REQUEST_RESPONSE_DAYS = 30;

export function dataRequestDueBy(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + DATA_REQUEST_RESPONSE_DAYS * 86_400_000);
}

/** The student or a linked parent/guardian may request export or deletion. */
export function canRequestDataAction(requester: Viewer, studentId: string): boolean {
  return (requester.role === "student" && requester.userId === studentId) || (requester.role === "parent" && !!requester.linkedStudentIds?.includes(studentId));
}
