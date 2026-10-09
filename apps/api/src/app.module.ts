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
import { ConsentController, ProfileController, SchoolController } from "./modules/people/people.controller";
import { ParentService, SchoolService } from "./modules/people/people.service";
import { ProfileService } from "./modules/profile/profile.service";
import { SessionController } from "./modules/sessions/session.controller";
import { SessionService } from "./modules/sessions/session.service";
import { ReportController } from "./modules/reports/report.controller";
import { EntitlementService } from "./modules/billing/entitlement.service";
import { PracticeController } from "./modules/practice/practice.controller";
import { PracticeLedger } from "./modules/practice/practice-ledger.service";
import { PracticeService } from "./modules/practice/practice.service";
import { XpService } from "./modules/practice/xp.service";
import { ReportService } from "./modules/reports/report.service";
import { TargetService } from "./modules/reports/target.service";

export interface AppDeps {
  db: Db;
  config: AppConfig;
  clock?: Clock;
  sms?: SmsProvider;
  email?: EmailProvider;
  push?: PushProvider;
  llm?: LlmClient;
  rateStore?: RateStore;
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
    ];
    return {
      module: AppModule,
      controllers: [AuthController, ConsentController, SchoolController, ProfileController, ContentController, SessionController, ReportController, PracticeController],
      providers: [
        { provide: DB, useValue: deps.db },
        { provide: CONFIG, useValue: deps.config },
        { provide: CLOCK, useValue: deps.clock ?? systemClock },
        { provide: SMS, useValue: deps.sms ?? new FakeSms() },
        { provide: EMAIL, useValue: deps.email ?? new FakeEmail() },
        { provide: PUSH, useValue: deps.push ?? new FakePush() },
        { provide: LLM, useValue: deps.llm ?? new NoLlm() },
        { provide: RATE_STORE, useValue: deps.rateStore ?? new RateStore() },
        { provide: APP_GUARD, useClass: AccessGuard },
        ...services,
      ],
      exports: services,
    };
  }
}
