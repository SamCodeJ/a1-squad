/**
 * Role-based access control. Deny by default: a role has a permission only if
 * it is listed here. Every API endpoint declares the permission it needs and
 * a guard calls `authorize`. Permissions in AUDITED_PERMISSIONS must also write
 * an audit-log entry (who, what, when, before/after) - see `auditEntry`.
 */

export type Role = "student" | "parent" | "teacher" | "school_admin" | "content_reviewer" | "platform_admin" | "reseller";

export const PERMISSIONS = [
  // Student
  "practice:own",
  "mock:take_own",
  "results:read_own",
  "group:join",
  "group:create_invite_only",
  "account:export_own",
  "account:delete_own",
  // Parent
  "child:link",
  "child:results:read",
  "billing:pay_for_child",
  "consent:manage_child",
  // Teacher
  "class:create",
  "class:assign_work",
  "class:progress:read",
  "class:supervised_mock:run",
  // School admin
  "school:licence:manage",
  "school:seats:assign",
  "school:reports:read",
  "school:results:upload",
  "school:classes:read_all",
  "school:teachers:verify",
  // Content
  "content:question:write",
  "content:question:review",
  "content:question:approve",
  "content:question:retire",
  "content:syllabus:write",
  // Platform admin
  "admin:exams:configure",
  "admin:plans:write",
  "admin:pricing:write",
  "admin:schools:manage",
  "admin:users:support",
  "admin:moderation:act",
  "admin:vouchers:manage",
  "admin:refunds:process",
  "admin:kpi:read",
  "admin:audit:read",
  "admin:data_requests:process",
  // Reseller
  "reseller:vouchers:sell",
  "reseller:commission:read",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  student: ["practice:own", "mock:take_own", "results:read_own", "group:join", "group:create_invite_only", "account:export_own", "account:delete_own"],
  parent: ["child:link", "child:results:read", "billing:pay_for_child", "consent:manage_child", "account:export_own", "account:delete_own"],
  teacher: ["class:create", "class:assign_work", "class:progress:read", "class:supervised_mock:run", "group:join"],
  school_admin: [
    "school:licence:manage",
    "school:seats:assign",
    "school:reports:read",
    "school:results:upload",
    "school:classes:read_all",
    "school:teachers:verify",
    "class:create",
    "class:progress:read",
    "class:supervised_mock:run",
  ],
  content_reviewer: ["content:question:write", "content:question:review", "content:question:approve", "content:question:retire"],
  platform_admin: [
    "content:question:write",
    "content:question:review",
    "content:question:approve",
    "content:question:retire",
    "content:syllabus:write",
    "admin:exams:configure",
    "admin:plans:write",
    "admin:pricing:write",
    "admin:schools:manage",
    "school:teachers:verify",
    "admin:users:support",
    "admin:moderation:act",
    "admin:vouchers:manage",
    "admin:refunds:process",
    "admin:kpi:read",
    "admin:audit:read",
    "admin:data_requests:process",
  ],
  reseller: ["reseller:vouchers:sell", "reseller:commission:read"],
};

export function permissionsOf(role: Role): readonly Permission[] {
  return ROLE_PERMISSIONS[role] ?? [];
}

export function authorize(role: Role | undefined | null, permission: Permission): boolean {
  if (!role) return false;
  return permissionsOf(role).includes(permission);
}

/** Admin and money/licence/content-approval actions are written to the audit log. */
export const AUDITED_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  "school:licence:manage",
  "school:seats:assign",
  "school:results:upload",
  "school:teachers:verify",
  "content:question:approve",
  "content:question:retire",
  "content:syllabus:write",
  "admin:exams:configure",
  "admin:plans:write",
  "admin:pricing:write",
  "admin:schools:manage",
  "admin:users:support",
  "admin:moderation:act",
  "admin:vouchers:manage",
  "admin:refunds:process",
  "admin:audit:read",
  "admin:data_requests:process",
]);

export function requiresAudit(permission: Permission): boolean {
  return AUDITED_PERMISSIONS.has(permission);
}

export interface AuditEntry {
  at: Date;
  actorId: string;
  actorRole: Role;
  permission: Permission;
  targetType: string;
  targetId: string;
  /** Redacted snapshot: never include passwords, OTPs or secrets. */
  before?: unknown;
  after?: unknown;
  ip?: string;
}

export function auditEntry(e: AuditEntry): Readonly<AuditEntry> {
  if (!authorize(e.actorRole, e.permission)) throw new Error("Refusing to audit an action the role may not perform");
  return Object.freeze({ ...e });
}
