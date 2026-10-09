/** Time zone and currency helpers. All prices are NGN, all days are Africa/Lagos. */

export const TIME_ZONE = "Africa/Lagos";
/** Lagos is UTC+1 all year (Nigeria has no daylight saving). */
const LAGOS_OFFSET_MS = 60 * 60 * 1000;

/** Calendar day (YYYY-MM-DD) in Africa/Lagos for an instant. Used for streaks and daily limits. */
export function lagosDay(at: Date): string {
  return new Date(at.getTime() + LAGOS_OFFSET_MS).toISOString().slice(0, 10);
}

/** Whole days between two Lagos calendar days (b - a). */
export function lagosDayDiff(a: string, b: string): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

/** Money is always stored as integer kobo (1 naira = 100 kobo). Never floats. */
export type Kobo = number;

export function naira(amount: number): Kobo {
  return Math.round(amount * 100);
}

export function formatNaira(kobo: Kobo): string {
  if (!Number.isInteger(kobo)) throw new Error("Kobo must be an integer");
  const sign = kobo < 0 ? "-" : "";
  const abs = Math.abs(kobo);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = abs % 100;
  return `${sign}\u20A6${whole}${frac ? "." + frac.toString().padStart(2, "0") : ""}`;
}

/** The Lagos calendar day `n` days after (or before, if negative) a Lagos day. */
export function addLagosDays(day: string, n: number): string {
  return new Date(Date.parse(day + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);
}

/** The instant the Lagos calendar month containing `at` began (midnight on the 1st, Lagos time). */
export function lagosMonthStart(at: Date): Date {
  return new Date(Date.parse(lagosDay(at).slice(0, 7) + "-01T00:00:00Z") - LAGOS_OFFSET_MS);
}

/** The instant a Lagos calendar day began. */
export function lagosDayStart(day: string): Date {
  return new Date(Date.parse(day + "T00:00:00Z") - LAGOS_OFFSET_MS);
}
