import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser } from "../../common/auth";
import { parse } from "../../common/errors";
import { PrivacyService } from "./privacy.service";

const uuid = new ParseUUIDPipe();
type FileRes = { setHeader(k: string, v: string): void; end(b: Buffer): void };
const deleteBody = z.object({ confirm: z.literal(true), password: z.string().max(200).optional() });

/** Your data: download it, see what you agreed to, or ask for the account to be deleted. A linked parent can do the same for a child. */
@Controller()
export class PrivacyController {
  constructor(@Inject(PrivacyService) private privacy: PrivacyService) {}

  private async file(res: FileRes, name: string, body: unknown) {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${name}"`);
    res.setHeader("Cache-Control", "private, no-store");
    res.end(Buffer.from(JSON.stringify(body, null, 2), "utf8"));
  }

  @Authorize("account:export_own")
  @Get("me/data-export")
  async exportMine(@CurrentUser() u: AuthUser, @Res() res: FileRes) {
    await this.file(res, "a1-squad-my-data.json", await this.privacy.export(u));
  }

  @Authorize("account:export_own")
  @Get("me/data-requests")
  mine(@CurrentUser() u: AuthUser) {
    return this.privacy.list(u);
  }

  @Authorize("account:delete_own")
  @Post("me/data-requests/delete")
  @HttpCode(201)
  deleteMine(@CurrentUser() u: AuthUser, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(deleteBody, body);
    return this.privacy.requestDeletion(u, { password: b.password }, req.ip);
  }

  @Authorize("account:delete_own")
  @Delete("me/data-requests/:id")
  cancelMine(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.privacy.cancelDeletion(u, id);
  }

  @Authorize("account:export_own")
  @Get("me/consents")
  consents(@CurrentUser() u: AuthUser) {
    return this.privacy.consents(u);
  }

  // ---- a parent, for a child

  @Authorize("consent:manage_child")
  @Get("parent/children/:studentId/data-export")
  async exportChild(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string, @Res() res: FileRes) {
    await this.file(res, "a1-squad-child-data.json", await this.privacy.export(u, studentId));
  }

  @Authorize("consent:manage_child")
  @Get("parent/children/:studentId/data-requests")
  child(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string) {
    return this.privacy.list(u, studentId);
  }

  @Authorize("consent:manage_child")
  @Post("parent/children/:studentId/data-requests/delete")
  @HttpCode(201)
  deleteChild(@CurrentUser() u: AuthUser, @Param("studentId", uuid) studentId: string, @Body() body: unknown, @Req() req: { ip?: string }) {
    const b = parse(deleteBody, body);
    return this.privacy.requestDeletion(u, { studentId, password: b.password }, req.ip);
  }

  @Authorize("consent:manage_child")
  @Delete("parent/children/:studentId/data-requests/:id")
  cancelChild(@CurrentUser() u: AuthUser, @Param("id", uuid) id: string) {
    return this.privacy.cancelDeletion(u, id);
  }

  // ---- support

  @Authorize("admin:data_requests:process")
  @Get("admin/data-requests")
  queue(@CurrentUser() u: AuthUser) {
    return this.privacy.queue(u);
  }
}
