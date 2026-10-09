import { StudentProfile, publicIdentity } from "./safety";

/**
 * Share cards (WhatsApp Status, Instagram Stories, TikTok).
 *  - Nothing is ever posted automatically: building a card requires an explicit
 *    student action.
 *  - Only a nickname or first name appears. Never full name, school or photo.
 *  - A score appears ONLY if the student ticked it. Children without consent
 *    cannot share at all.
 *  - Visual style (primary background, gold highlights, white text) is applied by
 *    the renderer from @a1/theme `shareCardTheme`; the data here has no colours.
 */

export type ShareCardKind = "drill_score" | "mock_improvement" | "streak_milestone" | "badge";
export type ShareField = "score" | "improvement" | "streak" | "badge_name" | "target_gap";

/** All three platforms use 9:16 full-screen vertical media. */
export const SHARE_CARD_SIZES = {
  whatsapp_status: { width: 1080, height: 1920 },
  instagram_story: { width: 1080, height: 1920 },
  tiktok: { width: 1080, height: 1920 },
} as const;
export type ShareTarget = keyof typeof SHARE_CARD_SIZES;

export interface ShareFacts {
  score?: string; // already formatted, e.g. "17/20"
  improvement?: string; // e.g. "+22 marks since your first mock"
  streak?: number;
  badgeName?: string;
  targetGap?: string;
}

export interface ShareCard {
  kind: ShareCardKind;
  name: string;
  fields: Partial<Record<ShareField, string | number>>;
  brandLine: string;
  challengeUrl?: string;
}

export class ShareCardError extends Error {}

export function buildShareCard(args: {
  kind: ShareCardKind;
  profile: StudentProfile;
  facts: ShareFacts;
  /** Fields the student ticked on the preview screen. Empty = name + brand only. */
  chosenFields: ShareField[];
  /** True only when the student tapped "Share". Background jobs must never set it. */
  explicitStudentAction: boolean;
  /** Under-18 without parent/school consent cannot share. */
  allowedToShare: boolean;
  challengeUrl?: string;
}): ShareCard {
  if (!args.explicitStudentAction) throw new ShareCardError("Share cards are only created by an explicit student action");
  if (!args.allowedToShare) throw new ShareCardError("Sharing is not available until parent or school consent is recorded");

  const chosen = new Set(args.chosenFields);
  const f = args.facts;
  const fields: ShareCard["fields"] = {};
  if (chosen.has("score") && f.score !== undefined) fields.score = f.score;
  if (chosen.has("improvement") && f.improvement !== undefined) fields.improvement = f.improvement;
  if (chosen.has("streak") && f.streak !== undefined) fields.streak = f.streak;
  if (chosen.has("badge_name") && f.badgeName !== undefined) fields.badge_name = f.badgeName;
  if (chosen.has("target_gap") && f.targetGap !== undefined) fields.target_gap = f.targetGap;

  return {
    kind: args.kind,
    // public scope: nickname or first name only
    name: publicIdentity(args.profile, "public").name,
    fields,
    brandLine: "A1 Squad",
    challengeUrl: args.challengeUrl,
  };
}
