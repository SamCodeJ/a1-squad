/** Small in-memory hand-offs between screens (not persisted). */
const badges = new Map<string, { code: string; name: string }[]>();

export function rememberNewBadges(sessionId: string, list: { code: string; name: string }[] | undefined) {
  if (list && list.length) badges.set(sessionId, list);
}

export function takeNewBadges(sessionId: string): { code: string; name: string }[] {
  const v = badges.get(sessionId) ?? [];
  badges.delete(sessionId);
  return v;
}
