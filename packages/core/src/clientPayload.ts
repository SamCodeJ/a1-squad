import { Question } from "./content";
import { optionOrder } from "./shuffle";

/**
 * What a client is allowed to receive for a question BEFORE answering. The
 * answer key, explanations, reviewer, author, status and history never leave
 * the server until the student has answered (drills) or submitted (mocks).
 * Options are sent already shuffled; the client never learns original positions.
 */
export interface ClientQuestion {
  id: string;
  subject: string;
  /** Position in this session; client numbers questions from this. */
  position: number;
  stem: string;
  options: string[];
  imageUrls: string[];
}

export function toClientQuestion(q: Question, position: number, sessionSeed: string | null): ClientQuestion {
  const order = sessionSeed ? optionOrder(sessionSeed, q.id, q.options.length) : q.options.map((_, i) => i);
  return {
    id: q.id,
    subject: q.subject,
    position,
    stem: q.stem,
    options: order.map((i) => q.options[i]!),
    imageUrls: q.imageUrls,
  };
}
