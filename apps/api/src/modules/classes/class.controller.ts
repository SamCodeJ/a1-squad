import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { parse } from "../../common/errors";
import { ClassService } from "./class.service";
import { ParentReportService } from "./parent-report.service";
import { SchoolDashboardService } from "./school-dashboard.service";
import { SharingService } from "./sharing.service";

const uuid = new ParseUUIDPipe();
const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);
const ip = (req: { ip?: string }) => req.ip;
type FileRes = { setHeader(k: string, v: string): void; end(b: Buffer): void };

/** Teachers: classes, invites, assignments, supervised sittings, and how the class is doing. */
@Controller("classes")
export class ClassController {
  constructor(@Inject(ClassService) private classes: ClassService) {}

  @Authorize("class:create")
  @Post()
  create(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.classes.create(u, parse(z.object({ name: z.string().trim().min(2).max(60), exam, schoolId: z.string().uuid().optional() }), body));
  }

  @Authorize("class:progress:read")
  @Get()
  mine(@CurrentUser() u: AuthUser) {
    return this.classes.mine(u);
  }

  // students enter a class code (declared before the :id routes)
  @Authorize("practice:own")
  @RateLimited("class_code")
  @Post("join")
  @HttpCode(200)
  join(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.classes.join(u, parse(z.object({ code: z.string().trim().min(6).max(12) }), body).code);
  }

  @Authorize("class:create")
  @Post(":id/archive")
  @HttpCode(200)
  archive(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.archive(u, id);
  }

  @Authorize("class:create")
  @Post(":id/invite")
  @HttpCode(200)
  invite(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.invite(u, id);
  }

  @Authorize("class:progress:read")
  @Get(":id/members")
  members(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.members(u, id);
  }

  @Authorize("class:create")
  @Delete(":id/members/:studentId")
  remove(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("studentId", uuid) studentId: string) {
    return this.classes.removeMember(u, id, studentId);
  }

  @Authorize("class:progress:read")
  @Get(":id/overview")
  overview(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.overview(u, id);
  }

  @Authorize("class:progress:read")
  @Get(":id/students/:studentId")
  student(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("studentId", uuid) studentId: string) {
    return this.classes.student(u, id, studentId);
  }

  // ---- assignments
  @Authorize("class:assign_work")
  @Post(":id/assignments")
  assign(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    const b = parse(
      z.object({
        title: z.string().trim().min(2).max(80),
        kind: z.enum(["drill", "challenge"]).default("drill"),
        subject: z.string().trim().min(2).max(30),
        topicId: z.string().uuid().optional(),
        count: z.number().int().min(5).max(30).default(10),
        dueAt: z.coerce.date(),
      }),
      body,
    );
    return this.classes.createAssignment(u, id, b);
  }

  @Authorize("class:progress:read")
  @Get(":id/assignments")
  assignments(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.assignments(u, id);
  }

  @Authorize("class:assign_work")
  @Post(":id/assignments/:assignmentId/cancel")
  @HttpCode(200)
  cancel(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("assignmentId", uuid) aid: string) {
    return this.classes.cancelAssignment(u, id, aid);
  }

  // ---- supervised sittings
  @Authorize("class:supervised_mock:run")
  @Post(":id/sittings")
  sit(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Body() body: unknown) {
    return this.classes.createSitting(u, id, parse(z.object({ kind: z.enum(["diagnostic", "full_mock"]), windowMinutes: z.number().int().min(5).max(240).default(60) }), body));
  }

  @Authorize("class:progress:read")
  @Get(":id/sittings")
  sittings(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.sittings(u, id);
  }

  @Authorize("class:supervised_mock:run")
  @Post(":id/sittings/:sittingId/close")
  @HttpCode(200)
  close(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string, @Param("sittingId", uuid) sid: string) {
    return this.classes.closeSitting(u, id, sid);
  }
}

/** Students: their classes, assigned work, supervised sittings, and what they share. */
@Controller("me")
export class StudentClassController {
  constructor(
    @Inject(ClassService) private classes: ClassService,
    @Inject(SharingService) private sharing: SharingService,
    @Inject(ParentReportService) private parentReports: ParentReportService,
  ) {}

  @Authorize("practice:own")
  @Get("classes")
  mine(@CurrentUser() u: AuthUser) {
    return this.classes.myClasses(u);
  }

  @Authorize("practice:own")
  @Post("classes/:id/leave")
  @HttpCode(200)
  leave(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.leave(u, id);
  }

  @Authorize("practice:own")
  @Get("assignments")
  assignments(@CurrentUser() u: AuthUser) {
    return this.classes.myAssignments(u);
  }

  @Authorize("practice:own")
  @Post("assignments/:id/start")
  startAssignment(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.classes.startAssignment(u, id);
  }

  @Authorize("mock:take_own")
  @RateLimited("class_code")
  @Post("sittings/join")
  @HttpCode(200)
  joinSitting(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.classes.joinSitting(u, parse(z.object({ code: z.string().trim().min(4).max(10) }), body).code);
  }

  @Authorize("practice:own")
  @Get("school-sharing")
  sharingStatus(@CurrentUser() u: AuthUser) {
    return this.sharing.status(u);
  }

  @Authorize("practice:own")
  @Post("school-sharing")
  @HttpCode(200)
  agree(@CurrentUser() u: AuthUser) {
    return this.sharing.studentAgrees(u);
  }

  @Authorize("practice:own")
  @Delete("school-sharing")
  stop(@CurrentUser() u: AuthUser) {
    return this.sharing.studentStops(u);
  }

  @Authorize("practice:own")
  @Get("parent-reports")
  sentAbout(@CurrentUser() u: AuthUser) {
    return this.parentReports.sentAbout(u);
  }
}

/** School admin dashboard. */
@Controller("school")
export class SchoolDashboardController {
  constructor(@Inject(SchoolDashboardService) private school: SchoolDashboardService) {}

  @Authorize("school:classes:read_all")
  @Get("overview")
  overview(@CurrentUser() u: AuthUser) {
    return this.school.overview(u);
  }

  @Authorize("school:seats:assign")
  @Get("seats")
  seats(@CurrentUser() u: AuthUser) {
    return this.school.seats(u);
  }

  @Authorize("school:seats:assign")
  @Post("seats")
  assign(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(z.object({ studentIds: z.array(z.string().uuid()).min(1).max(500), guardianConsentOnFile: z.boolean().optional() }), body);
    return this.school.assignSeats(u, b, ip(req));
  }

  @Authorize("school:seats:assign")
  @Delete("seats/:studentId")
  release(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string, @Req() req: { ip?: string }) {
    return this.school.releaseSeat(u, studentId, undefined, ip(req));
  }

  @Authorize("school:reports:read")
  @Get("reports/term.pdf")
  async termReport(@CurrentUser() u: AuthUser, @Res() res: FileRes) {
    const f = await this.school.termReportPdf(u);
    res.setHeader("Content-Type", f.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${f.filename}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.end(f.content);
  }

  @Authorize("school:results:upload")
  @Post("results")
  @HttpCode(200)
  results(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    return this.school.uploadResults(u, parse(z.object({ csv: z.string().min(1).max(500_000) }), body).csv, undefined, ip(req));
  }
}

/** Parents: an overview of a linked child, the weekly reports, and consent to share with the school. */
@Controller("parent")
export class ParentDashboardController {
  constructor(@Inject(ParentReportService) private reports: ParentReportService, @Inject(SharingService) private sharing: SharingService) {}

  @Authorize("child:results:read")
  @Get("children/:studentId/overview")
  overview(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string) {
    return this.reports.overview(u, studentId);
  }

  @Authorize("child:results:read")
  @Get("reports")
  list(@CurrentUser() u: AuthUser) {
    return this.reports.list(u);
  }

  @Authorize("child:results:read")
  @Get("reports/:id")
  get(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.reports.get(u, id);
  }

  @Authorize("consent:manage_child")
  @Post("children/:studentId/school-sharing")
  @HttpCode(200)
  agree(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string) {
    return this.sharing.parentAgrees(u, studentId);
  }
}
