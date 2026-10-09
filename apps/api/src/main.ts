import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { NestExpressApplication } from "@nestjs/platform-express";
import { join } from "node:path";
import { AppModule } from "./app.module";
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

  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot({ db, config }), { bodyParser: true });
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // behind the load balancer; req.ip is the client
  app.useBodyParser("json", { limit: "1mb" });
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.enableCors({ origin: [config.PUBLIC_WEB_URL], credentials: false });
  await app.listen(config.PORT);
  // eslint-disable-next-line no-console
  console.log(`A1 Squad API listening on :${config.PORT} (${config.APP_ENV})`);
}

void bootstrap();
