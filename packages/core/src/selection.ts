import { seededShuffle } from "./shuffle";

/**
 * Choosing which questions go into a session. Pure and seeded, so the same
 * inputs always give the same paper (testable, and a retried request cannot
 * produce a different one).
 */

export interface Candidate {
  questionId: string;
  versionId: string;
  topicId: string;
  subject: string;
  /** 1-5 */
  difficulty: number;
}

export interface SelectionOptions {
  /** Target share of easy (1-2), medium (3) and hard (4-5) questions. Must sum to about 1. */
  difficultyMix?: { easy: number; medium: number; hard: number };
  /** Relative importance of topics (e.g. syllabus weight). Missing = 1. */
  topicWeights?: ReadonlyMap<string, number>;
}

export const MOCK_DIFFICULTY_MIX = { easy: 0.3, medium: 0.5, hard: 0.2 } as const;
/** Diagnostics are about coverage, so difficulty is kept even. */
export const DIAGNOSTIC_DIFFICULTY_MIX = { easy: 0.34, medium: 0.33, hard: 0.33 } as const;

type Bucket = "easy" | "medium" | "hard";
const bucketOf = (d: number): Bucket => (d <= 2 ? "easy" : d === 3 ? "medium" : "hard");

/**
 * Spread across topics in proportion to their weight, and across difficulty
 * to match the target mix as closely as the pool allows. Never returns more
 * than `count`, never repeats a question, and returns fewer if the pool is smaller.
 */
export function selectQuestions(pool: readonly Candidate[], count: number, seed: string, opts: SelectionOptions = {}): Candidate[] {
  if (count <= 0) return [];
  const mix = opts.difficultyMix ?? MOCK_DIFFICULTY_MIX;
  const unique = new Map<string, Candidate>();
  for (const c of [...pool].sort((a, b) => a.questionId.localeCompare(b.questionId))) if (!unique.has(c.questionId)) unique.set(c.questionId, c);
  const shuffled = seededShuffle([...unique.values()], seed + "|pool");

  const byTopic = new Map<string, Candidate[]>();
  for (const c of shuffled) byTopic.set(c.topicId, [...(byTopic.get(c.topicId) ?? []), c]);
  const topicOrder = seededShuffle([...byTopic.keys()].sort(), seed + "|topics");

  const picked: Candidate[] = [];
  const perTopic = new Map<string, number>();
  const perBucket: Record<Bucket, number> = { easy: 0, medium: 0, hard: 0 };
  const weight = (t: string) => Math.max(0.0001, opts.topicWeights?.get(t) ?? 1);

  while (picked.length < count) {
    // topic furthest behind its fair share, among topics that still have questions
    let topic: string | null = null;
    let best = Infinity;
    for (const t of topicOrder) {
      if ((byTopic.get(t)?.length ?? 0) === 0) continue;
      const ratio = (perTopic.get(t) ?? 0) / weight(t);
      if (ratio < best) {
        best = ratio;
        topic = t;
      }
    }
    if (!topic) break; // pool exhausted

    // within the topic, the difficulty bucket furthest below its target share
    const options = byTopic.get(topic)!;
    const total = picked.length + 1;
    let chosenIdx = 0;
    let bestDeficit = -Infinity;
    options.forEach((c, i) => {
      const b = bucketOf(c.difficulty);
      const deficit = mix[b] * total - perBucket[b];
      if (deficit > bestDeficit) {
        bestDeficit = deficit;
        chosenIdx = i;
      }
    });
    const [c] = options.splice(chosenIdx, 1);
    picked.push(c!);
    perTopic.set(topic, (perTopic.get(topic) ?? 0) + 1);
    perBucket[bucketOf(c!.difficulty)]++;
  }
  return picked;
}

/** Questions to serve per subject for a diagnostic: a fixed fraction of the full paper, at least `min`. */
export function diagnosticCount(fullCount: number, fraction: number, min = 5): number {
  return Math.min(fullCount, Math.max(min, Math.ceil(fullCount * fraction)));
}
