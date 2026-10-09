import { Inject, Injectable } from "@nestjs/common";
import { BillingCycle, Kobo, documentNumber, lagosDay, schoolInvoiceKobo, schoolSeatsProblem } from "@a1/core";
import { DB, Db, all, one } from "../../db/db";
import { AuthUser, schoolIdsFor } from "../../common/auth";
import { AuditService } from "../../common/audit.service";
import { CLOCK, Clock } from "../../common/platform";
import { badRequest, conflict, forbidden, notFound } from "../../common/errors";
import { BillingService } from "./billing.service";
import { BillingSettingsService } from "./billing-settings.service";
import { dayString } from "./pass.service";
import { ngn, renderDocumentPdf } from "./document-pdf";

const addDays = (day: string, n: number) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);

interface InvoiceRow {
  id: string;
  number: string;
  school_id: string;
  school_name: string;
  licence_id: string | null;
  description: string;
  amount_kobo: string | number;
  status: "issued" | "paid" | "void";
  due_on: Date | string;
  issued_at: Date;
  paid_at: Date | null;
  paid_method: string | null;
  paid_reference: string | null;
}

const invoiceView = (i: InvoiceRow) => ({
  id: i.id,
  number: i.number,
  school: { id: i.school_id, name: i.school_name },
  licenceId: i.licence_id,
  description: i.description,
  amountKobo: Number(i.amount_kobo),
  status: i.status,
  dueOn: dayString(i.due_on),
  issuedAt: i.issued_at,
  paidAt: i.paid_at,
  paidMethod: i.paid_method,
  paidReference: i.paid_reference,
});

const SELECT_INVOICE = "SELECT i.*, s.name AS school_name FROM invoices i JOIN schools s ON s.id = i.school_id";

/** School licences (R1.10): a minimum of 50 students, an invoice, and a pay-by-link option. */
@Injectable()
export class SchoolBillingService {
  constructor(
    @Inject(DB) private db: Db,
    @Inject(CLOCK) private clock: Clock,
    @Inject(AuditService) private audit: AuditService,
    @Inject(BillingService) private billing: BillingService,
    @Inject(BillingSettingsService) private settings: BillingSettingsService,
  ) {}

  // ------------------------------------------------------------ admin

  async createLicence(
    actor: AuthUser,
    l: { schoolId: string; seats: number; cycle: BillingCycle; periodStart: string; periodEnd: string; pricePerSeatKobo?: Kobo; pilotWaiver?: boolean; activateNow?: boolean; dueOn?: string; note?: string },
    ip?: string,
  ) {
    const school = await one<{ id: string; name: string }>(this.db, "SELECT id, name FROM schools WHERE id = $1", [l.schoolId]);
    if (!school) return notFound("school_not_found");
    const problem = schoolSeatsProblem(l.seats, !!l.pilotWaiver);
    if (problem) return badRequest("seats_invalid", problem);
    if (l.periodEnd <= l.periodStart) return badRequest("period_invalid", "The licence must end after it starts.");
    const annual = l.pricePerSeatKobo ?? (await this.settings.settings()).schoolPricePerStudentKobo;
    // the stored price is per seat for the billing cycle (a term is a third of a year)
    const perSeat = l.cycle === "year" ? annual : Math.round(annual / 3);
    const amount = schoolInvoiceKobo(l.seats, l.cycle, annual);
    const now = this.clock.now();

    return this.db.tx(async (tx) => {
      const licence = (
        await tx.query<{ id: string }>(
          `INSERT INTO school_licences (school_id, seats_purchased, pilot_waiver, price_per_seat_kobo, billing_cycle, period_start, period_end, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [l.schoolId, l.seats, !!l.pilotWaiver, perSeat, l.cycle, l.periodStart, l.periodEnd, l.activateNow ? "active" : "pending"],
        )
      ).rows[0]!;
      let invoice: { id: string; number: string } | null = null;
      if (!l.activateNow) {
        const n = Number((await one<{ n: string }>(tx, "SELECT nextval('invoice_seq')::text AS n"))!.n);
        const number = documentNumber("INV", Number(lagosDay(now).slice(0, 4)), n);
        const row = (
          await tx.query<{ id: string }>(
            `INSERT INTO invoices (number, school_id, licence_id, description, amount_kobo, due_on, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [number, l.schoolId, licence.id, `${l.seats} students, ${l.cycle === "year" ? "annual" : "termly"} licence ${l.periodStart} to ${l.periodEnd}`, amount, l.dueOn ?? addDays(lagosDay(now), 14), l.note ?? null, actor.id],
          )
        ).rows[0]!;
        invoice = { id: row.id, number };
      }
      await this.audit.record(actor, "admin:schools:manage", { type: "school_licence", id: licence.id }, { after: { ...l, amountKobo: amount, perSeatKobo: perSeat } }, ip, tx);
      return { licenceId: licence.id, status: l.activateNow ? "active" : "pending", amountKobo: amount, invoice };
    });
  }

  async listLicences(schoolIds?: string[]) {
    const rows = await all<Record<string, unknown>>(
      this.db,
      `SELECT l.id, l.school_id, s.name AS school, l.seats_purchased, l.pilot_waiver, l.price_per_seat_kobo, l.billing_cycle, l.period_start, l.period_end, l.status,
              (SELECT count(*) FROM licence_seats ls WHERE ls.licence_id = l.id AND ls.released_at IS NULL) AS seats_used
       FROM school_licences l JOIN schools s ON s.id = l.school_id
       ${schoolIds ? "WHERE l.school_id = ANY($1::uuid[])" : ""} ORDER BY l.created_at DESC`,
      schoolIds ? [schoolIds] : [],
    );
    return {
      licences: rows.map((r) => ({
        id: r.id, school: { id: r.school_id, name: r.school }, seats: r.seats_purchased, seatsUsed: Number(r.seats_used), pilotWaiver: r.pilot_waiver,
        pricePerSeatKobo: Number(r.price_per_seat_kobo), cycle: r.billing_cycle, periodStart: dayString(r.period_start as Date), periodEnd: dayString(r.period_end as Date), status: r.status,
      })),
    };
  }

  async listInvoices(schoolIds?: string[]) {
    const rows = await all<InvoiceRow>(this.db, `${SELECT_INVOICE} ${schoolIds ? "WHERE i.school_id = ANY($1::uuid[])" : ""} ORDER BY i.issued_at DESC`, schoolIds ? [schoolIds] : []);
    return { invoices: rows.map(invoiceView) };
  }

  async markPaid(actor: AuthUser, invoiceId: string, p: { method: "bank_transfer" | "cash" | "other"; reference?: string }, ip?: string) {
    return this.db.tx(async (tx) => {
      const inv = await one<InvoiceRow>(tx, `${SELECT_INVOICE} WHERE i.id = $1 FOR UPDATE OF i`, [invoiceId]);
      if (!inv) return notFound("invoice_not_found");
      if (inv.status !== "issued") return conflict("invoice_not_open", `That invoice is already ${inv.status}.`);
      await tx.query("UPDATE invoices SET status = 'paid', paid_at = $2, paid_method = $3, paid_reference = $4 WHERE id = $1", [invoiceId, this.clock.now(), p.method, p.reference ?? null]);
      if (inv.licence_id) await tx.query("UPDATE school_licences SET status = 'active' WHERE id = $1 AND status = 'pending'", [inv.licence_id]);
      await this.audit.record(actor, "admin:schools:manage", { type: "invoice", id: invoiceId }, { before: { status: inv.status }, after: { status: "paid", ...p } }, ip, tx);
      return { id: invoiceId, status: "paid" as const };
    });
  }

  async voidInvoice(actor: AuthUser, invoiceId: string, reason: string, ip?: string) {
    return this.db.tx(async (tx) => {
      const inv = await one<InvoiceRow>(tx, `${SELECT_INVOICE} WHERE i.id = $1 FOR UPDATE OF i`, [invoiceId]);
      if (!inv) return notFound("invoice_not_found");
      if (inv.status !== "issued") return conflict("invoice_not_open", `That invoice is already ${inv.status}.`);
      await tx.query("UPDATE invoices SET status = 'void', note = $2 WHERE id = $1", [invoiceId, reason]);
      if (inv.licence_id) await tx.query("UPDATE school_licences SET status = 'cancelled' WHERE id = $1 AND status = 'pending'", [inv.licence_id]);
      await this.audit.record(actor, "admin:schools:manage", { type: "invoice", id: invoiceId }, { before: { status: inv.status }, after: { status: "void", reason } }, ip, tx);
      return { id: invoiceId, status: "void" as const };
    });
  }

  // ------------------------------------------------------------ school admin

  schoolIds(user: AuthUser): string[] {
    return schoolIdsFor(user, "school_admin");
  }

  private async ownInvoice(user: AuthUser, invoiceId: string): Promise<InvoiceRow> {
    const inv = await one<InvoiceRow>(this.db, `${SELECT_INVOICE} WHERE i.id = $1`, [invoiceId]);
    // someone else's invoice looks the same as one that does not exist
    if (!inv || !this.schoolIds(user).includes(inv.school_id)) return notFound("invoice_not_found");
    return inv;
  }

  async invoicePdf(user: AuthUser, invoiceId: string) {
    const inv = await this.ownInvoice(user, invoiceId);
    const content = await renderDocumentPdf({
      kind: "Invoice",
      number: inv.number,
      date: lagosDay(inv.issued_at),
      party: inv.school_name,
      lines: [{ label: inv.description, amount: ngn(Number(inv.amount_kobo)) }],
      totalLabel: inv.status === "paid" ? "Total paid" : "Total due",
      total: ngn(Number(inv.amount_kobo)),
      status: inv.status === "paid" ? "Paid" : inv.status === "void" ? "Void" : `Due ${dayString(inv.due_on)}`,
      footnotes: ["Readefined Solutions - A1 Squad school licence.", "Pay by the card link in the school dashboard, or by bank transfer quoting the invoice number."],
    });
    return { content, filename: `${inv.number}.pdf`, contentType: "application/pdf" };
  }

  /** A card payment link for the invoice. The paid amount is checked against the invoice, like any payment. */
  async createPayLink(user: AuthUser, invoiceId: string, ip?: string) {
    const inv = await this.ownInvoice(user, invoiceId);
    if (inv.status !== "issued") return conflict("invoice_not_open", `That invoice is already ${inv.status}.`);
    if (Number(inv.amount_kobo) < 10_000) return forbidden("This invoice is too small for a card payment.");
    const gw = this.billing.gateway();
    const reference = this.billing.newReference();
    const row = (
      await this.db.query<{ id: string }>(
        `INSERT INTO payments (reference, purpose, payer_id, invoice_id, gateway, amount_kobo, list_kobo) VALUES ($1,'school_invoice',$2,$3,$4,$5,$5) RETURNING id`,
        [reference, user.id, inv.id, gw.name, inv.amount_kobo],
      )
    ).rows[0]!;
    await this.audit.record(user, "school:licence:manage", { type: "invoice", id: inv.id }, { after: { payLink: reference } }, ip);
    return this.billing.startGateway(gw, row.id, reference, Number(inv.amount_kobo), user.id, { reference, invoice: inv.number });
  }
}
