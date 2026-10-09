/**
 * Child-safety rules: user-generated text filtering, what is shown publicly,
 * and who may message whom. Students are mostly under 18.
 */

// ---- User-generated text filter -----------------------------------------

export type TextViolation = "profanity" | "phone_number" | "social_handle" | "url" | "email";

export interface TextCheck {
  ok: boolean;
  violations: TextViolation[];
}

/**
 * Seed blocklist. The live list is DATA managed by moderators in the admin CMS
 * and passed in; this default is only a floor. Have Nigerian content reviewers
 * extend it with local-language and Pidgin terms before launch.
 */
export const DEFAULT_BLOCKLIST: readonly string[] = [
  "fuck", "shit", "bitch", "asshole", "bastard", "dick", "pussy", "cunt", "whore", "slut", "nigga", "nigger", "rape", "porn", "ashawo", "oloshi",
];

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", "$": "s" };
const DIGIT_WORDS = "zero|one|two|three|four|five|six|seven|eight|nine|oh";

/** Candidate words from the raw text AND a leetspeak-decoded copy ("sh1t", "f.u.c.k", "fuuuck"). */
function normaliseForProfanity(text: string): string[] {
  const lower = text.toLowerCase();
  const decoded = lower.replace(/(?<=[a-z])!(?=[a-z])/g, "i").replace(/[01345$7@]/g, (c) => LEET[c] ?? c);
  return [...wordVariants(lower), ...wordVariants(decoded)];
}

function wordVariants(lower: string): string[] {
  const tokens = lower.split(/[^a-z]+/).filter(Boolean);
  const collapsed = tokens.map((t) => t.replace(/(.)\1{2,}/g, "$1$1").replace(/(.)\1+/g, "$1"));
  // Spaced-out letters: "f u c k" -> "fuck"
  const joined: string[] = [];
  let run = "";
  for (const t of tokens) {
    if (t.length === 1) run += t;
    else {
      if (run.length > 2) joined.push(run);
      run = "";
    }
  }
  if (run.length > 2) joined.push(run);
  return [...tokens, ...collapsed, ...joined];
}

function hasPhoneNumber(text: string): boolean {
  // Join digits split by spaces, dashes, dots, brackets: "0803 123-4567" -> "08031234567"
  const squeezed = text.replace(/(?<=\d)[\s\-.()_/]+(?=\d)/g, "");
  if (/(?:\+?234|0)[789][01]\d{8}/.test(squeezed)) return true;
  if (/\d{9,}/.test(squeezed)) return true;
  // Digits spelled as words: "zero eight zero three ..."
  const wordRun = new RegExp(`(?:\\b(?:${DIGIT_WORDS})\\b[\\s,.-]*){7,}`, "i");
  return wordRun.test(text);
}

const SOCIAL = /(@[a-z0-9_.]{3,})|\b(whats\s*app|wa\.me|telegram|t\.me|insta(gram)?|snap(chat)?|tiktok|facebook|twitter|discord|signal|ig\s*[:@]|dm\s+me|call\s+me|text\s+me|hit\s+me\s+up|add\s+me)\b/i;
const URL_RE = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|ng|net|org|io|me|co|app|ly|link|gl)\b)/i;
const EMAIL_RE = /[a-z0-9._%+-]+\s*(@|\(at\)|\[at\]|\sat\s)\s*[a-z0-9.-]+\s*(\.|\(dot\)|\sdot\s)\s*[a-z]{2,}/i;

export function checkUserText(text: string, blocklist: readonly string[] = DEFAULT_BLOCKLIST): TextCheck {
  const violations: TextViolation[] = [];
  const bad = new Set(blocklist.map((w) => w.toLowerCase()));
  if (normaliseForProfanity(text).some((t) => bad.has(t))) violations.push("profanity");
  if (hasPhoneNumber(text)) violations.push("phone_number");
  if (EMAIL_RE.test(text)) violations.push("email");
  else if (SOCIAL.test(text)) violations.push("social_handle");
  if (URL_RE.test(text) && !violations.includes("email")) violations.push("url");
  return { ok: violations.length === 0, violations };
}

export function validateNickname(nick: string, blocklist?: readonly string[]): TextCheck & { reasonIfInvalid?: string } {
  const trimmed = nick.trim();
  if (trimmed.length < 3 || trimmed.length > 20) return { ok: false, violations: [], reasonIfInvalid: "Nicknames must be 3-20 characters." };
  const check = checkUserText(trimmed, blocklist);
  return check.ok ? check : { ...check, reasonIfInvalid: "Please choose a different nickname." };
}

// ---- What other people may see ------------------------------------------

export interface StudentProfile {
  nickname?: string | null;
  firstName: string;
  fullName: string;
  schoolName?: string | null;
  photoUrl?: string | null;
  /** Student (with parent/school consent for minors) opted in to showing more inside their school. */
  schoolVisibilityOptIn: boolean;
}

export type DisplayScope = "public" | "school_only";

export interface PublicIdentity {
  name: string;
  schoolName?: string;
  photoUrl?: string;
}

/**
 * Public leaderboards and share cards: a nickname or first name ONLY.
 * Full name, school and photo appear only when the student opted in AND the
 * surface is school-only.
 */
export function publicIdentity(p: StudentProfile, scope: DisplayScope): PublicIdentity {
  const first = p.firstName.trim().split(/\s+/)[0] || "Student";
  const base = p.nickname?.trim() || first;
  if (scope === "school_only" && p.schoolVisibilityOptIn) {
    const out: PublicIdentity = { name: p.fullName.trim() || base };
    if (p.schoolName) out.schoolName = p.schoolName;
    if (p.photoUrl) out.photoUrl = p.photoUrl;
    return out;
  }
  return { name: base };
}

// ---- Messaging ------------------------------------------------------------

export type GroupKind = "school_class" | "school_group" | "invite_only" | "public";

export interface GroupMembership {
  groupId: string;
  kind: GroupKind;
  active: boolean;
}

export interface Messenger {
  id: string;
  groups: GroupMembership[];
  blockedUserIds: string[];
}

export type DmDecision = { allowed: true; viaGroupId: string } | { allowed: false; reason: "self" | "blocked" | "no_shared_private_group" };

/**
 * Direct messages are allowed ONLY between people who are active members of
 * the same school group/class, or the same invite-only group they joined.
 * Public groups do not count. Strangers can never message anyone.
 */
export function canDirectMessage(sender: Messenger, recipient: Messenger): DmDecision {
  if (sender.id === recipient.id) return { allowed: false, reason: "self" };
  if (sender.blockedUserIds.includes(recipient.id) || recipient.blockedUserIds.includes(sender.id)) return { allowed: false, reason: "blocked" };
  const eligible = (m: GroupMembership) => m.active && m.kind !== "public";
  const theirs = new Set(recipient.groups.filter(eligible).map((g) => g.groupId));
  const shared = sender.groups.find((g) => eligible(g) && theirs.has(g.groupId));
  return shared ? { allowed: true, viaGroupId: shared.groupId } : { allowed: false, reason: "no_shared_private_group" };
}

/** Reports of user-generated text/profiles always go to moderators. */
export interface Report {
  reporterId: string;
  targetType: "nickname" | "group_name" | "comment" | "message" | "profile";
  targetId: string;
  reason: string;
}
