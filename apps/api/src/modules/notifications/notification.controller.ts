import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Put, Query } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser } from "../../common/auth";
import { parse } from "../../common/errors";
import { NotificationService } from "./notification.service";

/** A student's notification settings, devices and inbox. */
@Controller()
export class NotificationController {
  constructor(@Inject(NotificationService) private n: NotificationService) {}

  @Authorize("practice:own")
  @Get("me/notification-settings")
  settings(@CurrentUser() u: AuthUser) {
    return this.n.settings(u);
  }

  @Authorize("practice:own")
  @Put("me/notification-settings")
  update(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(
      z.object({
        pushEnabled: z.boolean().optional(),
        remindersEnabled: z.boolean().optional(),
        promoEnabled: z.boolean().optional(),
        extraChannel: z.enum(["sms", "whatsapp"]).nullable().optional(),
        reminderTime: z.string().regex(/^\d{2}:\d{2}$/).nullable().optional(),
      }),
      body,
    );
    return this.n.updateSettings(u, b);
  }

  @Authorize("practice:own")
  @Post("me/devices")
  @HttpCode(200)
  register(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    return this.n.registerDevice(u, parse(z.object({ token: z.string().trim().min(20).max(512), platform: z.enum(["android", "ios", "web"]) }), body));
  }

  @Authorize("practice:own")
  @Delete("me/devices/:token")
  remove(@CurrentUser() u: AuthUser, @Param("token") token: string) {
    return this.n.removeDevice(u, token.slice(0, 512));
  }

  @Authorize("practice:own")
  @Get("me/notifications")
  inbox(@CurrentUser() u: AuthUser, @Query() q: unknown) {
    return this.n.inbox(u, parse(z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }), q).limit);
  }

  @Authorize("practice:own")
  @Post("me/notifications/:id/read")
  @HttpCode(200)
  read(@CurrentUser() u: AuthUser, @Param("id", new ParseUUIDPipe()) id: string) {
    return this.n.markRead(u, id);
  }
}
