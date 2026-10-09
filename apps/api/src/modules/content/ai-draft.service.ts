import { Inject, Injectable } from "@nestjs/common";
import { NumericCheck, checkNumericAnswer } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, userCan } from "../../common/auth";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { ContentService, VersionRow } from "./content.service";

/** Provider-neutral. Any LLM (Anthropic, OpenAI, a local model) can sit behind this. */
export interface LlmClient {
  readonly model: string;
  draftSolution(q: { subject: string; stem: string; options: string[]; correctIndex: number }): Promise<LlmDraft>;
}
export interface LlmDraft {
  workedSolution: string;
  /** One entry per option; the correct option's entry is null. */
  optionExplanations: (string | null)[];
  /** The model's own final answer, used for the numeric check. */
  finalAnswer?: string;
}
export const LLM = Symbol("LLM");

/** Used when no provider is configured: refuses clearly instead of inventing content. */
export class NoLlm implements LlmClient {
  readonly model = "none";
  async draftSolution(): Promise<LlmDraft> {
    throw new Error("No AI provider is configured");
  }
}

/** Deterministic stand-in for tests. */
export class FakeLlm implements LlmClient {
  readonly model = "fake-llm-1";
  next: LlmDraft | null = null;
  calls = 0;
  async draftSolution(q: { options: string[]; correctIndex: number }): Promise<LlmDraft> {
    this.calls++;
    return (
      this.next ?? {
        workedSolution: "DRAFT worked solution.",
        optionExplanations: q.options.map((_, i) => (i === q.correctIndex ? null : "DRAFT: why this option is wrong.")),
        finalAnswer: q.options[q.correctIndex],
      }
    );
  }
}

/**
 * AI drafting is an assistant for authors, never a publisher:
 *  - the output is stored as `pending_review` and does NOT touch the question
 *  - a numeric check flags drafts whose answer disagrees with the marked-correct option
 *  - accepting a draft copies text into the question's draft version, which still needs a human reviewer
 */
@Injectable()
export class AiDraftService {
  constructor(@Inject(DB) private db: Db, @Inject(ContentService) private content: ContentService, @Inject(LLM) private llm: LlmClient) {}

  async request(actor: AuthUser, questionId: string) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    const v = await one<VersionRow>(this.db, "SELECT * FROM question_versions WHERE question_id = $1 ORDER BY version DESC LIMIT 1", [questionId]);
    if (!v) return notFound("question_not_found");
    if (v.status !== "draft") return conflict("not_a_draft", "AI drafting works on draft versions. Edit the question to start a new draft.");

    let draft: LlmDraft;
    try {
      draft = await this.llm.draftSolution({ subject: v.subject, stem: v.stem, options: v.options, correctIndex: v.correct_index });
    } catch {
      return badRequest("ai_unavailable", "AI drafting is not available right now. You can write the solution by hand.");
    }
    const check: NumericCheck = checkNumericAnswer(v.options[v.correct_index] ?? "", draft.finalAnswer);
    const explanations = draft.optionExplanations.length === v.options.length ? draft.optionExplanations : v.options.map(() => null);
    const row = await one<{ id: string }>(
      this.db,
      "INSERT INTO ai_drafts (question_version_id, requested_by, model, output, computed_check) VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id",
      [v.id, actor.id, this.llm.model, JSON.stringify({ workedSolution: draft.workedSolution, optionExplanations: explanations, finalAnswer: draft.finalAnswer ?? null }), check],
    );
    return {
      draftId: row!.id,
      computedCheck: check,
      warning: check === "mismatch" ? "The AI's answer does not match the option marked correct. Check the question and the key before using this draft." : undefined,
      output: { workedSolution: draft.workedSolution, optionExplanations: explanations },
    };
  }

  /** Copy an accepted draft into the question's draft version. A reviewer still has to approve the question. */
  async decide(actor: AuthUser, draftId: string, accept: boolean) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    return this.db.tx(async (tx) => {
      const d = await one<{ id: string; question_version_id: string; status: string; computed_check: NumericCheck; output: { workedSolution: string; optionExplanations: (string | null)[] } }>(
        tx,
        "SELECT * FROM ai_drafts WHERE id = $1 FOR UPDATE",
        [draftId],
      );
      if (!d) return notFound("draft_not_found");
      if (d.status !== "pending_review") return conflict("already_decided");
      if (accept) {
        if (d.computed_check === "mismatch") return conflict("numeric_mismatch", "This draft's answer disagrees with the marked-correct option, so it cannot be accepted. Fix the key or reject the draft.");
        const v = await one<{ status: string }>(tx, "SELECT status FROM question_versions WHERE id = $1 FOR UPDATE", [d.question_version_id]);
        if (v?.status !== "draft") return conflict("not_a_draft", "The question changed since this draft was made.");
        await tx.query("UPDATE question_versions SET worked_solution = $2, option_explanations = $3::jsonb, change_note = 'AI draft accepted - needs human review' WHERE id = $1", [
          d.question_version_id,
          d.output.workedSolution,
          JSON.stringify(d.output.optionExplanations),
        ]);
      }
      await tx.query("UPDATE ai_drafts SET status = $2, decided_by = $3 WHERE id = $1", [draftId, accept ? "accepted" : "rejected", actor.id]);
      return { status: accept ? "accepted" : "rejected" };
    });
  }

  async list(actor: AuthUser, questionId: string) {
    if (!userCan(actor, "content:question:write")) return forbidden();
    return all(this.db, "SELECT d.id, d.model, d.computed_check, d.status, d.created_at FROM ai_drafts d JOIN question_versions v ON v.id = d.question_version_id WHERE v.question_id = $1 ORDER BY d.created_at DESC", [questionId]);
  }
}
