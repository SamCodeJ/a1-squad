import { addLagosDays, lagosDay, lagosDayDiff, lagosDayStart } from "./locale";

/**
 * Release 1 gamification (R1.7, R1.8). Like rewards.ts, nothing here is ever an input to the predicted score.
 */

// ---- Ranks -----------------------------------------------------------------

export interface RankTier {
  name: string;
  /** Lifetime XP needed to hold this rank. */
  atXp: number;
}

export const MAX_RANK_TIERS = 12;

export const DEFAULT_RANK_TIERS: readonly RankTier[] = [
  { atXp: 0, name: "JSS Rookie" },
  { atXp: 100, name: "Junior Scholar" },
  { atXp: 300, name: "SS1 Challenger" },
  { atXp: 700, name: "SS2 Contender" },
  { atXp: 1500, name: "SS3 Achiever" },
  { atXp: 3000, name: "Exam Warrior" },
  { atXp: 6000, name: "Distinction Seeker" },
  { atXp: 10000, name: "Distinction Legend" },
];

/** Why a set of tiers would break the ladder (empty = fine). Names and thresholds are configurable, the shape is not. */
export function rankTierProblems(tiers: readonly RankTier[]): string[] {
  const problems: string[] = [];
  if (tiers.length < 2) problems.push("Add at least two ranks.");
  if (tiers.length > MAX_RANK_TIERS) problems.push(`Use at most ${MAX_RANK_TIERS} ranks.`);
  if (tiers[0] && tiers[0].atXp !== 0) problems.push("The first rank must start at 0 XP, so everyone has one.");
  tiers.forEach((t, i) => {
    if (!Number.isInteger(t.atXp) || t.atXp < 0) problems.push(`Rank ${i + 1}: XP must be a whole number, 0 or more.`);
    if (i > 0 && t.atXp <= tiers[i - 1]!.atXp) problems.push(`Rank ${i + 1}: XP must be higher than the rank before it.`);
    const name = t.name.trim();
    if (name.length < 2 || name.length > 30) problems.push(`Rank ${i + 1}: the name must be 2 to 30 characters.`);
  });
  if (new Set(tiers.map((t) => t.name.trim().toLowerCase())).size !== tiers.length) problems.push("Rank names must all be different.");
  return problems;
}

export interface RankStanding {
  rank: RankTier;
  index: number;
  next: RankTier | null;
  xpToNext: number | null;
  /** 0-100 of the way from this rank to the next. */
  progressPercent: number;
}

export function rankFor(xp: number, tiers: readonly RankTier[] = DEFAULT_RANK_TIERS): RankStanding {
  const sorted = [...tiers].sort((a, b) => a.atXp - b.atXp);
  let index = 0;
  sorted.forEach((t, i) => {
    if (xp >= t.atXp) index = i;
  });
  const rank = sorted[index]!;
  const next = sorted[index + 1] ?? null;
  return {
    rank,
    index,
    next,
    xpToNext: next ? next.atXp - xp : null,
    progressPercent: next ? Math.min(100, Math.floor(((xp - rank.atXp) / (next.atXp - rank.atXp)) * 100)) : 100,
  };
}

// ---- Streaks with freezes -----------------------------------------------------

/** One freeze is earned every time a streak reaches a multiple of this many days. */
export const FREEZE_EVERY_DAYS = 7;
export const MAX_FREEZES_HELD = 2;
/** A day counts when the student finishes a drill, diagnostic or mock with at least this many answered questions. */
export const QUALIFYING_SESSION_MIN_ANSWERS = 5;

export interface StreakReplay {
  /** What to show today: the streak is alive if they practised today or yesterday, or yesterday was missed and a freeze covers it. */
  current: number;
  longest: number;
  freezesHeld: number;
  freezesEarned: number;
  /** Days a freeze covered, so the streak did not break. */
  frozenDays: string[];
  lastDay: string | null;
  practisedToday: boolean;
  /** Practised yesterday but not yet today: the streak ends tonight unless they practise. */
  endsTonight: boolean;
}

/**
 * Replays a student's qualifying days (Lagos dates, ascending, unique). The streak is derived, never stored, so it cannot drift:
 * missing exactly one day spends a freeze if one is held; missing more days, or having no freeze, starts again at 1.
 * Reaching 7, 14, 21... days earns a freeze, up to two held.
 */
export function replayStreak(days: readonly string[], now: Date): StreakReplay {
  const today = lagosDay(now);
  const sorted = [...new Set(days)].filter((d) => d <= today).sort();
  let current = 0;
  let longest = 0;
  let freezes = 0;
  let earned = 0;
  let last: string | null = null;
  const frozenDays: string[] = [];
  for (const d of sorted) {
    if (last === null) current = 1;
    else {
      const gap = lagosDayDiff(last, d);
      if (gap === 1) current++;
      else if (gap === 2 && freezes > 0) {
        freezes--;
        frozenDays.push(addLagosDays(last, 1));
        current++;
      } else current = 1;
    }
    if (current > 1 && current % FREEZE_EVERY_DAYS === 0) {
      if (freezes < MAX_FREEZES_HELD) freezes++;
      earned++;
    }
    longest = Math.max(longest, current);
    last = d;
  }
  let visible = 0;
  if (last !== null) {
    const gap = lagosDayDiff(last, today);
    if (gap <= 1 || (gap === 2 && freezes > 0)) visible = current;
  }
  return {
    current: visible,
    longest,
    freezesHeld: freezes,
    freezesEarned: earned,
    frozenDays,
    lastDay: last,
    practisedToday: last === today,
    endsTonight: last !== null && lagosDayDiff(last, today) === 1 && visible > 0,
  };
}

// ---- Badges -----------------------------------------------------------------

/** Topic mastery: at least this share correct over at least this many FIRST-attempt questions in one topic. */
export const TOPIC_MASTERY_MIN_QUESTIONS = 20;
export const TOPIC_MASTERY_MIN_ACCURACY = 0.8;

export function isTopicMastered(firstAttempts: number, correct: number): boolean {
  return firstAttempts >= TOPIC_MASTERY_MIN_QUESTIONS && correct / firstAttempts >= TOPIC_MASTERY_MIN_ACCURACY;
}

// ---- Question of the Day --------------------------------------------------------

/** Below this many answers the share who got it right is too small to be meaningful, so it is not shown. */
export const QOTD_MIN_ANSWERS_FOR_PERCENT = 10;

export function qotdPercentCorrect(answers: number, correct: number): number | null {
  return answers >= QOTD_MIN_ANSWERS_FOR_PERCENT ? Math.round((correct / answers) * 100) : null;
}

// ---- Exam countdown --------------------------------------------------------------

export function daysUntil(examDay: string | null, now: Date): number | null {
  if (!examDay) return null;
  const n = lagosDayDiff(lagosDay(now), examDay);
  return n < 0 ? null : n;
}

// ---- Leaderboards ----------------------------------------------------------------

export const LEADERBOARD_MEASURES = ["improved", "consistency", "correct"] as const;
export type LeaderboardMeasure = (typeof LEADERBOARD_MEASURES)[number];
/** Shown by default; "questions correct" is available but the group admin must switch it on. */
export const DEFAULT_BOARDS: readonly LeaderboardMeasure[] = ["improved", "consistency"];

export const LEADERBOARD_PERIODS = ["week", "month", "season"] as const;
export type LeaderboardPeriod = (typeof LEADERBOARD_PERIODS)[number];

export interface PeriodRange {
  period: LeaderboardPeriod;
  fromDay: string;
  /** Exclusive. */
  toDay: string;
  from: Date;
  to: Date;
}

const range = (period: LeaderboardPeriod, fromDay: string, toDay: string): PeriodRange => ({ period, fromDay, toDay, from: lagosDayStart(fromDay), to: lagosDayStart(toDay) });

/** This week runs Monday to Sunday and this month is the calendar month, both in Lagos time. A season is the exam's season dates. */
export function periodRange(period: LeaderboardPeriod, now: Date, season?: { startsOn: string; endsOn: string } | null): PeriodRange | null {
  const today = lagosDay(now);
  if (period === "week") {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const monday = addLagosDays(today, -((dow + 6) % 7));
    return range("week", monday, addLagosDays(monday, 7));
  }
  if (period === "month") {
    const first = `${today.slice(0, 7)}-01`;
    const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
    const next = m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`;
    return range("month", first, next);
  }
  if (!season) return null;
  const end = addLagosDays(season.endsOn, 1);
  return range("season", season.startsOn, end);
}

export interface ScoredResult {
  at: Date;
  /** Overall percent of a server-validated, eligible test. */
  percent: number;
}

/**
 * "Most improved": the newest result in the period against the newest one before it (or, with none before, the first one
 * inside the period). Needs at least two results to say anything; null otherwise. Percent points, one decimal.
 */
export function improvementGain(results: readonly ScoredResult[], from: Date, to: Date): number | null {
  const sorted = [...results].sort((a, b) => a.at.getTime() - b.at.getTime());
  const before = sorted.filter((r) => r.at < from).pop();
  const inside = sorted.filter((r) => r.at >= from && r.at < to);
  if (inside.length === 0) return null;
  const latest = inside[inside.length - 1]!;
  const baseline = before ?? (inside.length >= 2 ? inside[0]! : null);
  if (!baseline) return null;
  return Math.round((latest.percent - baseline.percent) * 10) / 10;
}

export interface BoardCandidate {
  id: string;
  nickname: string;
  value: number;
}

export interface BoardRow extends BoardCandidate {
  rank: number;
}

/** Highest first, ties share a rank (1, 1, 3), ties listed A to Z by nickname. Zero and negative values are not ranked. */
export function rankBoard(entries: readonly BoardCandidate[]): BoardRow[] {
  const ranked = entries.filter((e) => e.value > 0).sort((a, b) => b.value - a.value || a.nickname.localeCompare(b.nickname));
  const out: BoardRow[] = [];
  ranked.forEach((e, i) => out.push({ ...e, rank: i > 0 && out[i - 1]!.value === e.value ? out[i - 1]!.rank : i + 1 }));
  return out;
}

// ---- Group goals -----------------------------------------------------------------

export interface GoalProgress {
  done: number;
  target: number;
  percent: number;
  achieved: boolean;
}

export function goalProgress(done: number, target: number): GoalProgress {
  const safeTarget = Math.max(1, target);
  return { done, target: safeTarget, percent: Math.min(100, Math.floor((done / safeTarget) * 100)), achieved: done >= safeTarget };
}
