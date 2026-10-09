import { SHARE_CARD_SIZES, ShareCard, ShareTarget } from "@a1/core";
import { shareCardTheme as T } from "@a1/theme";

const esc = (s: string | number) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const HEADLINE: Record<ShareCard["kind"], string> = {
  drill_score: "Practice done",
  mock_improvement: "Getting better",
  streak_milestone: "On a streak",
  badge: "New badge",
};

const LABEL: Record<string, string> = { score: "Score", improvement: "Progress", streak: "Day streak", badge_name: "Badge", target_gap: "Gap to target" };

/** Long text is shortened to fit one line of the card. */
const fit = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1)}\u2026`);

/**
 * The share card as a 9:16 picture: the brand colour as background, gold highlights and light text, from the theme tokens.
 * Content stays inside the middle of the frame so WhatsApp, Instagram and TikTok overlays do not cover it.
 * It holds the nickname or first name, only the fields the student ticked, and the challenge link if there is one.
 */
export function renderShareCardSvg(card: ShareCard, target: ShareTarget): string {
  const { width, height } = SHARE_CARD_SIZES[target];
  const cx = width / 2;
  const rows = Object.entries(card.fields).filter(([, v]) => v !== undefined && v !== "");
  const parts: string[] = [];
  parts.push(`<rect width="${width}" height="${height}" fill="${T.background}"/>`);
  parts.push(`<rect x="${cx - 120}" y="330" width="240" height="10" rx="5" fill="${T.highlight}"/>`);
  parts.push(`<text x="${cx}" y="480" text-anchor="middle" font-family="sans-serif" font-size="64" font-weight="700" fill="${T.highlight}">${esc(HEADLINE[card.kind].toUpperCase())}</text>`);
  parts.push(`<text x="${cx}" y="640" text-anchor="middle" font-family="sans-serif" font-size="110" font-weight="700" fill="${T.text}">${esc(fit(card.name, 16))}</text>`);

  let y = 860;
  for (const [key, value] of rows) {
    parts.push(`<text x="${cx}" y="${y}" text-anchor="middle" font-family="sans-serif" font-size="46" fill="${T.text}">${esc(LABEL[key] ?? key)}</text>`);
    parts.push(`<text x="${cx}" y="${y + 120}" text-anchor="middle" font-family="sans-serif" font-size="130" font-weight="700" fill="${T.highlight}">${esc(fit(String(value), 18))}</text>`);
    y += 280;
  }

  if (card.challengeUrl) {
    parts.push(`<text x="${cx}" y="1400" text-anchor="middle" font-family="sans-serif" font-size="64" font-weight="700" fill="${T.text}">Can you beat me?</text>`);
    parts.push(`<text x="${cx}" y="1480" text-anchor="middle" font-family="sans-serif" font-size="40" fill="${T.highlight}">${esc(fit(card.challengeUrl.replace(/^https?:\/\//, ""), 40))}</text>`);
  }
  parts.push(`<text x="${cx}" y="1580" text-anchor="middle" font-family="sans-serif" font-size="56" font-weight="700" fill="${T.highlight}">${esc(card.brandLine)}</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${esc(`${card.name}: ${HEADLINE[card.kind]}`)}">${parts.join("")}</svg>`;
}
