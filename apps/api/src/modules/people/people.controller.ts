import { Body, Controller, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query, Req } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, Public, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { ConsentService } from "../consent/consent.service";
import { ProfileService } from "../profile/profile.service";
import { ParentService, SchoolService, SupportService } from "./people.service";
import { AuditService } from "../../common/audit.service";

const phone = z.string().trim().min(8).max(20);
const ip = (req: { ip?: string }) => req.ip;

@Controller()
export class ConsentController {
  constructor(@Inject(ConsentService) private consent: ConsentService, @Inject(ParentService) private parents: ParentService) {}

  // student side
  @Authorize("practice:own")
  @RateLimited("otp_request")
  @Post("consent/parent/request")
  @HttpCode(200)
  request(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.consent.request(u, parse(z.object({ parentPhone: phone }), body).parentPhone, ip(req));
  }

  @Authorize("practice:own")
  @Post("me/parent-invite")
  invite(@CurrentUser() u: AuthUser) {
    return this.parents.createInvite(u);
  }

  // parent's public page (they are not logged in)
  @Public()
  @Get("consent/:id")
  info(@Param("id", new ParseUUIDPipe()) id: string) {
    return this.consent.publicInfo(id);
  }

  @Public()
  @RateLimited("otp_request")
  @Post("consent/:id/resend")
  @HttpCode(200)
  resend(@Param("id", new ParseUUIDPipe()) id: string, @Req() req: { ip?: string }) {
    return this.consent.resend(id, ip(req));
  }

  @Public()
  @RateLimited("otp_verify")
  @Post("consent/:id/confirm")
  @HttpCode(200)
  confirm(@Param("id", new ParseUUIDPipe()) id: string, @Body() body: unknown) {
    const b = parse(z.object({ otp: z.string().trim().length(6), agree: z.boolean(), allowParentReports: z.boolean().default(true) }), body);
    return this.consent.confirm(id, b.otp, { agree: b.agree, allowParentReports: b.allowParentReports });
  }

  // logged-in parent
  @Authorize("child:link")
  @Post("parent/link")
  @HttpCode(200)
  link(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.parents.linkByCode(u, parse(z.object({ code: z.string().trim().min(6).max(12) }), body).code);
  }

  @Authorize("child:link")
  @Get("parent/children")
  children(@CurrentUser() u: AuthUser) {
    return this.parents.listChildren(u);
  }

  @Authorize("consent:manage_child")
  @Post("parent/children/:studentId/consent")
  @HttpCode(200)
  grant(@CurrentUser() u: AuthUser, @Param("studentId", new ParseUUIDPipe()) studentId: string, @Body() body: unknown) {
    const b = parse(z.object({ allowParentReports: z.boolean().default(true) }), body ?? {});
    return this.consent.grantInApp(u, studentId, b.allowParentReports);
  }

  @Authorize("consent:manage_child")
  @Post("parent/children/:studentId/consent/withdraw")
  @HttpCode(200)
  withdraw(@CurrentUser() u: AuthUser, @Param("studentId", new ParseUUIDPipe()) studentId: string, @Body() body: unknown) {
    const b = parse(z.object({ purpose: z.enum(["account_processing", "parent_reports", "school_data_sharing", "marketing"]) }), body);
    return this.consent.withdraw(u, studentId, b.purpose);
  }
}

@Controller()
export class SchoolController {
  constructor(@Inject(SchoolService) private schools: SchoolService) {}

  @Public()
  @Get("schools")
  search(@Query("q") q = "") {
    return this.schools.search(q);
  }

  @Public()
  @RateLimited("register")
  @Post("schools/licence-requests")
  request(@Body() body: unknown) {
    return this.schools.requestLicence(
      parse(
        z.object({
          schoolName: z.string().trim().min(2).max(120),
          contactName: z.string().trim().min(2).max(80),
          phone: phone.optional(),
          email: z.string().trim().email().max(200).optional(),
          estimatedStudents: z.number().int().min(1).max(100000).optional(),
        }),
        body,
      ),
    );
  }

  @Authorize("admin:schools:manage")
  @Post("admin/schools")
  create(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.schools.create(u, parse(z.object({ name: z.string().trim().min(2).max(120), state: z.string().max(40).optional(), lga: z.string().max(60).optional(), listed: z.boolean().optional() }), body), ip(req));
  }

  @Authorize("admin:schools:manage")
  @Post("admin/schools/:id/admins")
  createAdmin(@CurrentUser() u: AuthUser, @Param("id", new ParseUUIDPipe()) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ nickname: z.string().trim().min(3).max(20), phone: phone.optional(), email: z.string().trim().email().optional(), realName: z.string().max(80).optional() }), body);
    return this.schools.createSchoolAdmin(u, id, b, ip(req));
  }

  @Authorize("school:teachers:verify")
  @Get("schools/:id/teachers/pending")
  pending(@CurrentUser() u: AuthUser, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.schools.pendingTeachers(u, id);
  }

  @Authorize("school:teachers:verify")
  @Post("schools/:id/teachers/:userId/decision")
  @HttpCode(200)
  decide(@CurrentUser() u: AuthUser, @Param("id", new ParseUUIDPipe()) id: string, @Param("userId", new ParseUUIDPipe()) userId: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ approve: z.boolean(), note: z.string().max(300).optional() }), body);
    return this.schools.decideTeacher(u, id, userId, b.approve, b.note, ip(req));
  }

  @Authorize("admin:schools:manage")
  @Get("admin/schools")
  list(@CurrentUser() u: AuthUser) {
    return this.schools.listAll(u);
  }

  @Authorize("admin:schools:manage")
  @Get("admin/licence-requests")
  requests(@CurrentUser() u: AuthUser) {
    return this.schools.listLicenceRequests(u);
  }
}

@Controller("admin")
export class SupportController {
  constructor(
    @Inject(SupportService) private support: SupportService,
    @Inject(AuditService) private audit: AuditService,
  ) {}

  @Authorize("admin:users:support")
  @Get("users")
  search(@CurrentUser() u: AuthUser, @Query("q") q = "") {
    return this.support.search(u, q);
  }

  @Authorize("admin:users:support")
  @Post("users/:id/revoke-sessions")
  @HttpCode(200)
  revoke(@CurrentUser() u: AuthUser, @Param("id", new ParseUUIDPipe()) id: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.support.revokeSessions(u, id, parse(z.object({ reason: z.string().min(3).max(300) }), body).reason, ip(req));
  }

  @Authorize("admin:audit:read")
  @Get("audit-log")
  auditLog(@Query() q: Record<string, string>) {
    const f = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).optional(), permission: z.string().max(80).optional(), targetType: z.string().max(40).optional() }), q);
    return this.audit.list(f);
  }
}

@Controller()
export class ProfileController {
  constructor(@Inject(ProfileService) private profile: ProfileService) {}

  @Public()
  @Get("exams")
  exams() {
    return this.profile.publicExams();
  }

  @Authorize("practice:own")
  @Put("me/profile")
  update(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(
      z.object({
        classLevel: z.enum(["SS1", "SS2", "SS3", "graduate"]).optional(),
        schoolId: z.string().uuid().nullable().optional(),
        schoolNameFreeText: z.string().max(80).nullable().optional(),
        dailyMinutes: z.number().int().min(5).max(240).optional(),
        notifyTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
        targetScore: z.number().int().min(0).max(400).nullable().optional(),
      }),
      body,
    );
    return this.profile.update(u, b);
  }

  @Authorize("practice:own")
  @Get("me/exams")
  myExams(@CurrentUser() u: AuthUser) {
    return this.profile.getExams(u);
  }

  @Authorize("practice:own")
  @Put("me/exams")
  setExams(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(
      z.object({ exams: z.array(z.object({ exam: z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]), subjects: z.array(z.string().max(30)).min(1).max(12), primary: z.boolean().optional() })).min(1).max(4) }),
      body,
    );
    return this.profile.setExams(u, b.exams);
  }
}
