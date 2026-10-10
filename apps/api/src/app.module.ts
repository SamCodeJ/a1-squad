import { DynamicModule, Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AccessGuard, RATE_STORE, RateStore, TokenService, UserLoader } from "./common/auth";
import { AuditService } from "./common/audit.service";
import {
  AppConfig,
  CLOCK,
  CONFIG,
  Clock,
  EMAIL,
  EmailProvider,
  FakeEmail,
  FakePush,
  FakeSms,
  PUSH,
  PushProvider,
  SMS,
  SmsProvider,
  systemClock,
} from "./common/platform";
import { DB, Db } from "./db/db";
import { AuthController } from "./modules/auth/auth.controller";
import { AuthService } from "./modules/auth/auth.service";
import { OtpService } from "./modules/auth/otp.service";
import { ConsentService } from "./modules/consent/consent.service";
import { AdminConfigService } from "./modules/content/admin-config.service";
import { AiDraftService, LLM, LlmClient, NoLlm } from "./modules/content/ai-draft.service";
import { ContentController } from "./modules/content/content.controller";
import { ContentService } from "./modules/content/content.service";
import { ImportService } from "./modules/content/import.service";
import { ExamCatalog } from "./modules/exams/exam-catalog.service";
import { ConsentController, ProfileController, SchoolController, SupportController } from "./modules/people/people.controller";
import { ParentService, SchoolService, SupportService } from "./modules/people/people.service";
import { ProfileService } from "./modules/profile/profile.service";
import { SessionController } from "./modules/sessions/session.controller";
import { SessionService } from "./modules/sessions/session.service";
import { ReportController } from "./modules/reports/report.controller";
import { EntitlementService } from "./modules/billing/entitlement.service";
import { PracticeController } from "./modules/practice/practice.controller";
import { PracticeLedger } from "./modules/practice/practice-ledger.service";
import { PracticeService } from "./modules/practice/practice.service";
import { XpService } from "./modules/practice/xp.service";
import { BillingAdminController, ResellerController, SchoolBillingController } from "./modules/billing/billing-admin.controller";
import { BillingAdminService } from "./modules/billing/billing-admin.service";
import { BillingSettingsService } from "./modules/billing/billing-settings.service";
import { BillingController, WebhookController } from "./modules/billing/billing.controller";
import { BillingService } from "./modules/billing/billing.service";
import { FlutterwaveGateway, GATEWAYS, GatewayMap, PaystackGateway } from "./modules/billing/gateway";
import { PassService } from "./modules/billing/pass.service";
import { SchoolBillingService } from "./modules/billing/school-billing.service";
import { VoucherService } from "./modules/billing/voucher.service";
import { ReportService } from "./modules/reports/report.service";
import { TargetService } from "./modules/reports/target.service";
import { ClassService } from "./modules/classes/class.service";
import { ParentDashboardController, ClassController, SchoolDashboardController, StudentClassController } from "./modules/classes/class.controller";
import { ParentReportService } from "./modules/classes/parent-report.service";
import { SchoolDashboardService } from "./modules/classes/school-dashboard.service";
import { SharingService } from "./modules/classes/sharing.service";
import { GamificationController, GroupController } from "./modules/gamification/gamification.controller";
import { GamificationService } from "./modules/gamification/gamification.service";
import { GroupService } from "./modules/gamification/group.service";
import { LeaderboardService } from "./modules/gamification/leaderboard.service";
import { QotdService } from "./modules/gamification/qotd.service";
import { ChallengeService } from "./modules/sharing/challenge.service";
import { ReferralService } from "./modules/sharing/referral.service";
import { ShareService } from "./modules/sharing/share.service";
import { PublicSharingController, SharingController } from "./modules/sharing/sharing.controller";
import { AnalyticsController, KpiController } from "./modules/analytics/analytics.controller";
import { HealthController } from "./modules/ops/health.controller";
import { AnalyticsService } from "./modules/analytics/analytics.service";
import { KpiService } from "./modules/analytics/kpi.service";
import { PrivacyController } from "./modules/privacy/privacy.controller";
import { PrivacyService } from "./modules/privacy/privacy.service";
import { NotificationController } from "./modules/notifications/notification.controller";
import { NotificationService } from "./modules/notifications/notification.service";
import { ResultController } from "./modules/results/result.controller";
import { ResultService } from "./modules/results/result.service";

export interface AppDeps {
  db: Db;
  config: AppConfig;
  clock?: Clock;
  sms?: SmsProvider;
  email?: EmailProvider;
  push?: PushProvider;
  llm?: LlmClient;
  rateStore?: RateStore;
  /** Payment gateways. Defaults to the ones configured by environment variables. */
  gateways?: GatewayMap;
}

function gatewaysFromConfig(c: AppConfig): GatewayMap {
  const g: GatewayMap = {};
  if (c.PAYSTACK_SECRET_KEY) g.paystack = new PaystackGateway(c.PAYSTACK_SECRET_KEY);
  if (c.FLUTTERWAVE_SECRET_KEY && c.FLUTTERWAVE_SECRET_HASH) g.flutterwave = new FlutterwaveGateway(c.FLUTTERWAVE_SECRET_KEY, c.FLUTTERWAVE_SECRET_HASH);
  return g;
}

/** Every dependency that touches the outside world is injected, so tests run the real app with fakes. */
@Module({})
export class AppModule {
  static forRoot(deps: AppDeps): DynamicModule {
    const services = [
      TokenService,
      UserLoader,
      AuditService,
      OtpService,
      AuthService,
      ConsentService,
      ParentService,
      SchoolService,
      SupportService,
      ProfileService,
      ExamCatalog,
      ContentService,
      ImportService,
      AiDraftService,
      AdminConfigService,
      SessionService,
      ReportService,
      EntitlementService,
      XpService,
      PracticeLedger,
      PracticeService,
      TargetService,
      BillingSettingsService,
      PassService,
      BillingService,
      BillingAdminService,
      VoucherService,
      SchoolBillingService,
      SharingService,
      ClassService,
      SchoolDashboardService,
      ParentReportService,
      GamificationService,
      QotdService,
      LeaderboardService,
      GroupService,
      ChallengeService,
      ShareService,
      ReferralService,
      AnalyticsService,
      KpiService,
      NotificationService,
      ResultService,
      PrivacyService,
    ];
    return {
      module: AppModule,
      controllers: [AuthController, ConsentController, SchoolController, SupportController, ProfileController, ContentController, SessionController, ReportController, PracticeController, BillingController, WebhookController, BillingAdminController, SchoolBillingController, ResellerController, ClassController, StudentClassController, SchoolDashboardController, ParentDashboardController, GamificationController, GroupController, SharingController, PublicSharingController, AnalyticsController, KpiController, NotificationController, ResultController, PrivacyController, HealthController],
      providers: [
        { provide: DB, useValue: deps.db },
        { provide: CONFIG, useValue: deps.config },
        { provide: CLOCK, useValue: deps.clock ?? systemClock },
        { provide: SMS, useValue: deps.sms ?? new FakeSms() },
        { provide: EMAIL, useValue: deps.email ?? new FakeEmail() },
        { provide: PUSH, useValue: deps.push ?? new FakePush() },
        { provide: LLM, useValue: deps.llm ?? new NoLlm() },
        { provide: GATEWAYS, useValue: deps.gateways ?? gatewaysFromConfig(deps.config) },
        { provide: RATE_STORE, useValue: deps.rateStore ?? new RateStore() },
        { provide: APP_GUARD, useClass: AccessGuard },
        ...services,
      ],
      exports: services,
    };
  }
}
