import { Body, Controller, Get, HttpCode, Inject, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { Authorize, AuthUser, CurrentUser, RateLimited } from "../../common/auth";
import { badRequest, parse } from "../../common/errors";
import { ANALYTICS_EVENTS, AnalyticsEvent, AnalyticsService, CLIENT_EVENTS } from "./analytics.service";
import { KpiService } from "./kpi.service";

const exam = z.enum(["UTME", "WASSCE", "NECO", "POST_UTME"]);

/** The app reports the few things only it can see (such as the paywall being shown). Everything else the server records itself. */
@Controller()
export class AnalyticsController {
  constructor(@Inject(AnalyticsService) private analytics: AnalyticsService) {}

  @Authorize("practice:own")
  @RateLimited("analytics_event")
  @Post("me/events")
  @HttpCode(202)
  async event(@CurrentUser() u: AuthUser, @Body() body: unknown) {
    const b = parse(z.object({ event: z.enum(ANALYTICS_EVENTS), props: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional() }), body);
    if (!CLIENT_EVENTS.includes(b.event as AnalyticsEvent)) return badRequest("event_not_allowed", "That event is recorded by the server.");
    await this.analytics.track(b.event, u.id, b.props);
    return { ok: true };
  }
}

/** The internal dashboard. Read by staff with the KPI permission only. */
@Controller("admin/kpi")
export class KpiController {
  constructor(@Inject(KpiService) private kpi: KpiService) {}

  @Authorize("admin:kpi:read")
  @Get()
  weekly(@Query() q: unknown) {
    const b = parse(z.object({ weeks: z.coerce.number().int().min(1).max(52).default(12), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), exam: exam.optional() }), q);
    return this.kpi.weekly(b);
  }

  @Authorize("admin:kpi:read")
  @Get("season")
  season(@Query() q: unknown) {
    const b = parse(z.object({ exam, seasonId: z.string().uuid().optional() }), q);
    return this.kpi.season(b.exam, b.seasonId);
  }
}
