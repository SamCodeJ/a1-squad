import { Inject, Injectable } from "@nestjs/common";
import {
  DEFAULT_MIN_CHARGE_KOBO,
  DEFAULT_PRICES,
  DEFAULT_RESELLER_COMMISSION_RATE,
  DEFAULT_SCHOOL_PRICE_PER_STUDENT_KOBO,
  Kobo,
  PurchasablePlan,
  SIBLING_DISCOUNT_PERCENT,
} from "@a1/core";
import { DB, Db, all } from "../../db/db";

export interface BillingSettings {
  minChargeKobo: Kobo;
  siblingDiscountPercent: number;
  resellerCommissionRate: number;
  /** When a reseller earns: when they sell a code, or when the buyer redeems it. */
  commissionBasis: "sold" | "redeemed";
  /** Annual price per student; a term is a third of this. */
  schoolPricePerStudentKobo: Kobo;
}

export const DEFAULT_SETTINGS: BillingSettings = {
  minChargeKobo: DEFAULT_MIN_CHARGE_KOBO,
  siblingDiscountPercent: SIBLING_DISCOUNT_PERCENT,
  resellerCommissionRate: DEFAULT_RESELLER_COMMISSION_RATE,
  commissionBasis: "sold",
  schoolPricePerStudentKobo: DEFAULT_SCHOOL_PRICE_PER_STUDENT_KOBO,
};

export interface PriceRow {
  plan: PurchasablePlan;
  name: string;
  amountKobo: Kobo;
  durationDays: number | null;
  active: boolean;
}

/** Everything the CMS can change about money, read in one place. */
@Injectable()
export class BillingSettingsService {
  constructor(@Inject(DB) private db: Db) {}

  async settings(db: Db = this.db): Promise<BillingSettings> {
    const rows = await all<{ key: string; value: unknown }>(db, "SELECT key, value FROM plan_settings WHERE key <> 'limits'");
    const m = new Map(rows.map((r) => [r.key, r.value]));
    const num = (k: string, d: number) => (typeof m.get(k) === "number" ? (m.get(k) as number) : d);
    return {
      minChargeKobo: num("min_charge_kobo", DEFAULT_SETTINGS.minChargeKobo),
      siblingDiscountPercent: num("sibling_discount_percent", DEFAULT_SETTINGS.siblingDiscountPercent),
      resellerCommissionRate: num("reseller_commission_rate", DEFAULT_SETTINGS.resellerCommissionRate),
      commissionBasis: m.get("commission_basis") === "redeemed" ? "redeemed" : "sold",
      schoolPricePerStudentKobo: num("school_price_per_student_kobo", DEFAULT_SETTINGS.schoolPricePerStudentKobo),
    };
  }

  async prices(db: Db = this.db): Promise<Record<PurchasablePlan, PriceRow>> {
    const rows = await all<{ plan: PurchasablePlan; name: string; amount_kobo: string | number; duration_days: number | null; active: boolean }>(db, "SELECT plan, name, amount_kobo, duration_days, active FROM plan_prices");
    const out = {} as Record<PurchasablePlan, PriceRow>;
    for (const plan of ["weekly", "season"] as const) {
      const r = rows.find((x) => x.plan === plan);
      out[plan] = r
        ? { plan, name: r.name, amountKobo: Number(r.amount_kobo), durationDays: r.duration_days, active: r.active }
        : { plan, ...DEFAULT_PRICES[plan], active: true };
    }
    return out;
  }
}
