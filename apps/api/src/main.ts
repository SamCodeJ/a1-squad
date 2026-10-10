import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { join } from "node:path";
import { AppModule } from "./app.module";
import { configureApp } from "./bootstrap";
import { SessionService } from "./modules/sessions/session.service";
import { ReferralService } from "./modules/sharing/referral.service";
import { ParentReportService } from "./modules/classes/parent-report.service";
import { NotificationService } from "./modules/notifications/notification.service";
import { PrivacyService } from "./modules/privacy/privacy.service";
import { loadConfig } from "./common/platform";
import { Db, fromPglite, fromPgPool } from "./db/db";
import { loadMigrations, migrate } from "./db/migrate";
import { seed } from "./db/seed";

/**
 * One-command start: with no DATABASE_URL the API runs on an embedded Postgres
 * (PGlite) stored in ./.data, migrated and seeded on first start. With a
 * DATABASE_URL it uses that server and only migrates (never seeds) unless
 * SEED_ON_START=1 (staging only).
 */
async function buildDb(databaseUrl: string | undefined): Promise<{ db: Db; seedOnStart: boolean }> {
  if (!databaseUrl) {
    const { PGlite } = await import("@electric-sql/pglite");
    return { db: fromPglite(new PGlite(join(process.cwd(), ".data", "pglite"))), seedOnStart: true };
  }
  const pg = await import("pg");
  pg.types.setTypeParser(1082, (v: string) => new Date(v + "T00:00:00Z")); // `date` columns as UTC midnight
  return { db: fromPgPool(new pg.Pool({ connectionString: databaseUrl, max: 10 }) as never), seedOnStart: process.env.SEED_ON_START === "1" };
}

async function bootstrap() {
  const config = loadConfig();
  const { db, seedOnStart } = await buildDb(config.DATABASE_URL);
  await migrate(db, loadMigrations(join(__dirname, "..", "migrations")));
  if (seedOnStart && config.APP_ENV !== "production") await seed(db);

  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot({ db, config }), { bodyParser: false });
  configureApp(app, { trustProxy: 1 /* behind the load balancer: req.ip is the client */, corsOrigins: [config.PUBLIC_WEB_URL, ...config.CORS_ORIGINS.split(",").map((o) => o.trim()).filter(Boolean)] });
  await app.listen(config.PORT);
  // housekeeping: finish timed tests whose time is up, close abandoned ones
  const sessions = app.get(SessionService);
  setInterval(() => void sessions.sweep().catch((e) => console.error("sweep failed", e)), 60_000).unref();
  // weekly parent reports: only does anything on Sunday evening (Lagos); safe if several instances run it
  const parentReports = app.get(ParentReportService);
  setInterval(() => void parentReports.runDue().catch((e) => console.error("parent reports failed", e)), 15 * 60_000).unref();
  // referral rewards for friends whose parent confirmed their account after the diagnostic; safe with several instances
  const referrals = app.get(ReferralService);
  setInterval(() => void referrals.runDue().catch((e) => console.error("referral sweep failed", e)), 30 * 60_000).unref();
  // reminders, streak warnings, comebacks, due work, challenge results, exam countdowns: de-duplicated and claimed per message, so several instances are safe
  const notifications = app.get(NotificationService);
  setInterval(() => void notifications.runDue().catch((e) => console.error("notification run failed", e)), 5 * 60_000).unref();
  // account deletions whose cooling-off period has ended; each request is claimed before it runs, so several instances are safe
  const privacy = app.get(PrivacyService);
  setInterval(() => void privacy.runDue().catch((e) => console.error("deletion run failed", e)), 10 * 60_000).unref();
  // eslint-disable-next-line no-console
  console.log(`A1 Squad API listening on :${config.PORT} (${config.APP_ENV})`);
}

void bootstrap();
