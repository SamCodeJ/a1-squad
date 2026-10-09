import { Inject, Injectable } from "@nestjs/common";
import { ExamConfig, ExamId } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { notFound } from "../../common/errors";
import { AppConfig, CONFIG } from "../../common/platform";

export interface Edition {
  editionId: string;
  examId: string;
  status: "draft" | "confirmed" | "live";
  config: ExamConfig;
}

type EditionRow = { edition_id: string; exam_id: string; code: ExamId; name: string; year: number; active: boolean; status: Edition["status"]; config: Omit<ExamConfig, "id" | "year" | "name" | "active"> };

/** Exam structure is DATA. Everything that needs timings, subjects or grade bands loads it here. */
@Injectable()
export class ExamCatalog {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CONFIG) private cfg: AppConfig,
  ) {}

  /** In production students are only ever served editions an admin has taken live (every CONFIRM item resolved). */
  private get gate() {
    return this.cfg.APP_ENV === "production" ? " AND ed.status = 'live'" : "";
  }

  private toEdition(r: EditionRow): Edition {
    return {
      editionId: r.edition_id,
      examId: r.exam_id,
      status: r.status,
      config: { ...r.config, id: r.code, year: r.year, name: r.name, active: r.active } as ExamConfig,
    };
  }

  private static readonly SELECT = `SELECT ed.id AS edition_id, e.id AS exam_id, e.code, e.name, ed.year, ed.active, ed.status, ed.config
                                     FROM exam_editions ed JOIN exams e ON e.id = ed.exam_id`;

  /** Editions students can currently pick (active in this release). */
  async listActive(db: Db = this.db): Promise<Edition[]> {
    return (await all<EditionRow>(db, ExamCatalog.SELECT + " WHERE ed.active" + this.gate + " ORDER BY e.code, ed.year DESC")).map((r) => this.toEdition(r));
  }

  /** Every exam's newest edition config, including inactive exams (used to validate content that targets them). */
  async configsForValidation(db: Db = this.db): Promise<ExamConfig[]> {
    const rows = await all<EditionRow>(db, ExamCatalog.SELECT + " ORDER BY e.code, ed.year DESC");
    const seen = new Set<string>();
    const latest: EditionRow[] = [];
    for (const r of rows) {
      if (seen.has(r.code)) continue;
      seen.add(r.code);
      latest.push(r);
    }
    return latest.map((r) => this.toEdition(r).config);
  }

  async getActive(code: ExamId, db: Db = this.db): Promise<Edition> {
    const r = await one<EditionRow>(db, ExamCatalog.SELECT + " WHERE ed.active AND e.code = $1" + this.gate + " ORDER BY ed.year DESC LIMIT 1", [code]);
    return r ? this.toEdition(r) : notFound("exam_not_available");
  }

  async getByEditionId(id: string, db: Db = this.db): Promise<Edition> {
    const r = await one<EditionRow>(db, ExamCatalog.SELECT + " WHERE ed.id = $1", [id]);
    return r ? this.toEdition(r) : notFound("exam_not_found");
  }
}
