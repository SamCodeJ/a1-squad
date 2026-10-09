/**
 * Deterministic shuffling for mocks (principle 5: randomise question order and
 * option order). The server stores one seed per mock session, so it can
 * reproduce the exact order the student saw and map the chosen position back to
 * the ORIGINAL option index for scoring - the client never learns which
 * position is correct.
 */

/** FNV-1a 32-bit string hash. */
export function hashSeed(seed: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG. */
export function rng(seed: string): () => number {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates; returns a new array. */
export function seededShuffle<T>(items: readonly T[], seed: string): T[] {
  const out = [...items];
  const rand = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Presentation order of options for one question: element `p` is the ORIGINAL
 * index shown at position `p`.
 */
export function optionOrder(sessionSeed: string, questionId: string, optionCount: number): number[] {
  return seededShuffle(Array.from({ length: optionCount }, (_, i) => i), `${sessionSeed}|opts|${questionId}`);
}

/** Question order for a mock. Each subject is shuffled independently. */
export function questionOrder(sessionSeed: string, subject: string, questionIds: readonly string[]): string[] {
  return seededShuffle(questionIds, `${sessionSeed}|qs|${subject}`);
}

/** Convert the position the student tapped back to the original option index. */
export function originalOptionIndex(order: number[], tappedPosition: number): number {
  const original = order[tappedPosition];
  if (original === undefined) throw new Error("Position out of range");
  return original;
}
