import { Controller, Get, HttpException, HttpStatus, Inject } from "@nestjs/common";
import { Public } from "../../common/auth";
import { DB, Db } from "../../db/db";

/**
 * For the load balancer and uptime monitor. Public on purpose, and it says nothing about the system beyond up or down.
 *  - /health: the process is running.
 *  - /ready:  the process can reach the database (answers 503 otherwise, so traffic is routed away).
 */
@Controller()
export class HealthController {
  constructor(@Inject(DB) private db: Db) {}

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
}
