import { Controller, Get, Header, HttpException, HttpStatus, Inject, Req, Res } from "@nestjs/common";
import { Public } from "../../common/auth";
import { DB, Db } from "../../db/db";
import { buildOpenApi, docsHtml, listHttpRoutes } from "./openapi";

type HtmlRes = { setHeader(k: string, v: string): void; type(t: string): HtmlRes; send(b: string): void };
type ExpressApp = { router?: { stack: unknown[] }; _router?: { stack: unknown[] } };

/**
 * For the load balancer and uptime monitor. Public on purpose, and it says nothing about the system beyond up or down.
 *  - /health: the process is running.
 *  - /ready:  the process can reach the database (answers 503 otherwise, so traffic is routed away).
 *  - /openapi.json and /docs: the live route list (R1.18 API documentation).
 */
@Controller()
export class HealthController {
  constructor(@Inject(DB) private db: Db) {}

  private spec(app: ExpressApp) {
    return buildOpenApi(listHttpRoutes(app));
  }

  @Public()
  @Get("health")
  health() {
    return { status: "ok" };
  }

  @Public()
  @Get("ready")
  async ready() {
    try {
      await this.db.query("SELECT 1");
    } catch {
      throw new HttpException({ status: "unavailable" }, HttpStatus.SERVICE_UNAVAILABLE);
    }
    return { status: "ready" };
  }

  @Public()
  @Get("openapi.json")
  openapi(@Req() req: { app: ExpressApp }) {
    return this.spec(req.app);
  }

  @Public()
  @Get("docs")
  @Header("Content-Type", "text/html; charset=utf-8")
  docs(@Req() req: { app: ExpressApp }, @Res() res: HtmlRes) {
    res.type("html").send(docsHtml(this.spec(req.app)));
  }
}
