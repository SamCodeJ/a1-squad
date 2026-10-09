import { NestExpressApplication } from "@nestjs/platform-express";
import { json } from "express";

/** Request size limits: small by default; only the question-import preview accepts a large file. */
export const DEFAULT_JSON_LIMIT = "100kb";
export const IMPORT_JSON_LIMIT = "3mb";
/** A school's real-results CSV (at most 500 KB of text, plus JSON escaping). */
export const RESULTS_JSON_LIMIT = "700kb";
/** A student's result slip: up to 3 MB of picture, which grows by a third as base64. */
export const RESULT_SLIP_JSON_LIMIT = "5mb";

/**
 * Shared by `main.ts` and the tests so both run the same HTTP settings.
 * Create the app with `{ bodyParser: false }` before calling this.
 */
export function configureApp(app: NestExpressApplication, opts: { trustProxy?: boolean | number; corsOrigins?: string[] } = {}) {
  app.disable("x-powered-by");
  if (opts.trustProxy !== undefined) app.set("trust proxy", opts.trustProxy);
  app.use("/admin/imports/preview", json({ limit: IMPORT_JSON_LIMIT }));
  app.use("/school/results", json({ limit: RESULTS_JSON_LIMIT }));
  app.use("/me/real-results", json({ limit: RESULT_SLIP_JSON_LIMIT }));
  // keep the raw bytes: payment webhooks are verified against an HMAC of the exact body
  app.use(json({ limit: DEFAULT_JSON_LIMIT, verify: (req, _res, buf) => void ((req as { rawBody?: Buffer }).rawBody = buf) }));
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  if (opts.corsOrigins) app.enableCors({ origin: opts.corsOrigins, credentials: false });
}
