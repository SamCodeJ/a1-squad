import { addLagosDays } from "./locale";

/**
 * Revenge rounds (R1.5, paid): a question answered wrongly comes back after
 * 1, 3 and 7 days. Answering it correctly on return earns bonus XP.
 *
 * Only a student's FIRST attempt at a question schedules a revenge round, so
 * the schedule cannot be restarted by getting a question wrong again.
 */

export const REVENGE_STAGES = [1, 3, 7] as const;
export type RevengeStage = (typeof REVENGE_STAGES)[number];

export interface RevengeSlot {
  stage: RevengeStage;
  /** Lagos calendar day the question is due back. */
  dueOn: string;
}

export function revengeSchedule(missedOn: string): RevengeSlot[] {
  return REVENGE_STAGES.map((stage) => ({ stage, dueOn: addLagosDays(missedOn, stage) }));
}

/** A slot is due on its day and stays due until it is answered (a student who skips a day still gets it). */
export function isRevengeDue(dueOn: string, today: string): boolean {
  return dueOn <= today;
}

/**
 * When several stages of the same question are overdue at once (the student was away),
 * ask the question once, and settle all the overdue stages with that one answer.
 */
export function stagesToSettle<T extends { stage: number; dueOn: string }>(slots: readonly T[], today: string): T[] {
  return slots.filter((s) => isRevengeDue(s.dueOn, today));
}
