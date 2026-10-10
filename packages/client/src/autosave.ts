import { ApiError } from "./http";

/**
 * Answer autosave for tests on patchy networks.
 *
 * Every change is written to local storage first and sent in batches. The
 * server keeps the answer with the highest `clientSeq` per question, so
 * resending is always safe. If the device goes offline the answers stay
 * queued; when the test is resumed (even on another device) the queue is
 * seeded from the server's sequence numbers so new answers always win.
 */

export interface KeyValueStore {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export class MemoryKeyValueStore implements KeyValueStore {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, value);
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

export interface AnswerPayload {
  questionId: string;
  selectedPosition: number | null;
  clientSeq: number;
  timeSpentMs?: number;
  changes?: number;
  flagged?: boolean;
}

export interface AnswerDraft {
  questionId: string;
  selectedPosition: number | null;
  timeSpentMs?: number;
  flagged?: boolean;
}

/** What the student learns after answering. Paid plans also get the worked solution and why their choice was wrong. */
export interface Explanation {
  short: string | null;
  workedSolution?: string | null;
  wrongOption?: string | null;
  /** A worked solution exists but the plan does not include it: the app offers it honestly. */
  fullAvailableOnUpgrade: boolean;
}

export interface DrillFeedback {
  questionId: string;
  correct: boolean;
  correctPosition: number;
  explanation: Explanation;
  xp: number;
}

export interface SaveResponse {
  saved: number;
  ignored: number;
  feedback: DrillFeedback[];
  locked: string[];
  remainingSeconds: number | null;
}

export type FlushOutcome =
  | { status: "empty" }
  | { status: "sent"; response: SaveResponse }
  | { status: "offline"; pending: number }
  | { status: "closed" }
  | { status: "rejected"; error: ApiError };

export interface AnswerQueueOptions {
  sessionId: string;
  send: (answers: AnswerPayload[]) => Promise<SaveResponse>;
  store?: KeyValueStore;
  /** Largest batch the server accepts. */
  batchSize?: number;
}

interface Persisted {
  seq: Record<string, number>;
  pending: Record<string, AnswerPayload>;
}

export class AnswerQueue {
  private seq = new Map<string, number>();
  private pending = new Map<string, AnswerPayload>();
  private changes = new Map<string, number>();
  private flushing: Promise<FlushOutcome> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closedByServer = false;
  private readonly key: string;
  private readonly batch: number;
  private readonly store: KeyValueStore;

  constructor(private opts: AnswerQueueOptions) {
    this.key = `a1:answers:${opts.sessionId}`;
    this.batch = Math.min(opts.batchSize ?? 100, 200);
    this.store = opts.store ?? new MemoryKeyValueStore();
  }

  get isClosed() {
    return this.closedByServer;
  }

  get pendingCount() {
    return this.pending.size;
  }

  pendingAnswers(): AnswerPayload[] {
    return [...this.pending.values()];
  }

  /** Reload what was queued before the app was closed. */
  async load(): Promise<void> {
    const raw = await this.store.getItem(this.key);
    if (!raw) return;
    try {
      const p = JSON.parse(raw) as Persisted;
      for (const [q, n] of Object.entries(p.seq ?? {})) this.seq.set(q, Math.max(n, this.seq.get(q) ?? 0));
      for (const [q, a] of Object.entries(p.pending ?? {})) this.pending.set(q, a);
    } catch {
      await this.store.removeItem(this.key);
    }
  }

  /** After resuming from the server, make sure new answers outrank saved ones. */
  seedFromServer(answers: { questionId: string; clientSeq: number }[]): void {
    for (const a of answers) this.seq.set(a.questionId, Math.max(a.clientSeq, this.seq.get(a.questionId) ?? 0));
  }

  /** Record an answer (or a cleared answer, or a flag) and persist it. */
  async record(draft: AnswerDraft): Promise<AnswerPayload> {
    const next = (this.seq.get(draft.questionId) ?? 0) + 1;
    this.seq.set(draft.questionId, next);
    const previous = this.pending.get(draft.questionId);
    const changed = previous && previous.selectedPosition !== draft.selectedPosition ? 1 : 0;
    const changes = (this.changes.get(draft.questionId) ?? 0) + changed;
    this.changes.set(draft.questionId, changes);
    const payload: AnswerPayload = {
      questionId: draft.questionId,
      selectedPosition: draft.selectedPosition,
      clientSeq: next,
      timeSpentMs: draft.timeSpentMs,
      changes,
      flagged: draft.flagged,
    };
    this.pending.set(draft.questionId, payload);
    await this.persist();
    return payload;
  }

  private async persist() {
    if (this.pending.size === 0) {
      await this.store.removeItem(this.key);
      return;
    }
    const p: Persisted = { seq: Object.fromEntries(this.seq), pending: Object.fromEntries(this.pending) };
    await this.store.setItem(this.key, JSON.stringify(p));
  }

  /** Send everything queued. Safe to call often; concurrent calls share one send. */
  flush(): Promise<FlushOutcome> {
    this.flushing ??= this.run().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async run(): Promise<FlushOutcome> {
    if (this.closedByServer) return { status: "closed" };
    let last: SaveResponse | null = null;
    let sentAny = false;
    // loop: answers recorded while a send is in flight go in the next batch
    while (this.pending.size > 0) {
      const batch = this.pendingAnswers().slice(0, this.batch);
      let response: SaveResponse;
      try {
        response = await this.opts.send(batch);
      } catch (e) {
        if (e instanceof ApiError) {
          if (e.isNetwork || e.status >= 500) return { status: "offline", pending: this.pending.size };
          if (e.code === "session_closed") {
            this.closedByServer = true;
            return { status: "closed" };
          }
          return { status: "rejected", error: e };
        }
        throw e;
      }
      for (const sent of batch) {
        const now = this.pending.get(sent.questionId);
        if (now && now.clientSeq <= sent.clientSeq) this.pending.delete(sent.questionId);
      }
      await this.persist();
      sentAny = true;
      last = last ? { ...response, feedback: [...last.feedback, ...response.feedback], saved: last.saved + response.saved, ignored: last.ignored + response.ignored, locked: [...last.locked, ...response.locked] } : response;
    }
    return sentAny && last ? { status: "sent", response: last } : { status: "empty" };
  }

  /** Flush on a timer (mocks); the caller stops it when the test ends. */
  start(intervalMs = 15_000): void {
    this.stop();
    this.timer = setInterval(() => void this.flush(), intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async clear(): Promise<void> {
    this.stop();
    this.pending.clear();
    await this.store.removeItem(this.key);
  }
}
