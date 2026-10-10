"use client";

import { useState } from "react";
import { Doc } from "@a1/client";
import { formatNaira } from "@a1/core/client";
import { api } from "../../../lib/api";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Field, Load, Select, Table } from "../../../ui/ui";

export default function AdminBilling() {
  const overview = useAsync(() => api.admin.billingOverview(), []);
  const payments = useAsync(() => api.admin.payments({ limit: 50 }), []);
  const coupons = useAsync(() => api.admin.coupons(), []);
  const batches = useAsync(() => api.admin.voucherBatches(), []);
  const commission = useAsync(() => api.admin.commission(), []);
  const invoices = useAsync(() => api.admin.invoices(), []);

  const [couponCode, setCouponCode] = useState("");
  const [couponValue, setCouponValue] = useState("25");
  const [batchName, setBatchName] = useState("Pilot pack");
  const [batchQty, setBatchQty] = useState("20");
  const [seasonExam, setSeasonExam] = useState("UTME");
  const [seasonStart, setSeasonStart] = useState("2026-11-01");
  const [seasonEnd, setSeasonEnd] = useState("2027-07-31");
  const [earlyUntil, setEarlyUntil] = useState("2026-12-31");
  const [earlyPrice, setEarlyPrice] = useState("500000");
  const [grantStudent, setGrantStudent] = useState("");
  const [grantReason, setGrantReason] = useState("");
  const [refundRef, setRefundRef] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [plainCodes, setPlainCodes] = useState<string[] | null>(null);
  const [weeklyKobo, setWeeklyKobo] = useState("");
  const [seasonKobo, setSeasonKobo] = useState("");

  const reloadMoney = () => Promise.all([overview.reload(), payments.reload(), coupons.reload(), batches.reload(), commission.reload()]);

  const saveWeekly = useAction(async () => {
    await api.admin.setPrice("weekly", { amountKobo: Number(weeklyKobo) });
    await overview.reload();
  });
  const saveSeason = useAction(async () => {
    await api.admin.setPrice("season", { amountKobo: Number(seasonKobo), durationDays: null });
    await overview.reload();
  });
  const makeCoupon = useAction(async () => {
    await api.admin.createCoupon({ code: couponCode.trim(), kind: "percent", value: Number(couponValue), plans: ["weekly", "season"] });
    setCouponCode("");
    await coupons.reload();
  });
  const makeBatch = useAction(async () => {
    const r = await api.admin.createVoucherBatch({ name: batchName.trim(), plan: "weekly", quantity: Number(batchQty) });
    setPlainCodes((r as { codes?: string[] }).codes ?? null);
    await batches.reload();
  });
  const makeSeason = useAction(async () => {
    await api.admin.createSeason({
      exam: seasonExam,
      startsOn: seasonStart,
      endsOn: seasonEnd,
      earlyBirdUntil: earlyUntil || null,
      earlyBirdPriceKobo: earlyPrice ? Number(earlyPrice) : null,
    });
    await overview.reload();
  });
  const grant = useAction(async () => {
    await api.admin.grantPass({ studentId: grantStudent.trim(), plan: "weekly", exam: "UTME", reason: grantReason.trim() });
    setGrantStudent("");
    setGrantReason("");
  });
  const refund = useAction(async () => {
    await api.admin.refund(refundRef.trim(), { reason: refundReason.trim() });
    setRefundRef("");
    setRefundReason("");
    await reloadMoney();
  });

  return (
    <div className="stack">
      <Load state={overview}>
        {(o) => {
          const prices: Doc[] = o.prices ?? [];
          const seasons: Doc[] = o.seasons ?? [];
          return (
            <>
              <Card title="Prices (kobo)">
                <p className="muted">Placeholders until Readefined sets live prices. Changes are audited.</p>
                <Table
                  headers={["Plan", "Name", "Price", "Days"]}
                  rows={prices.map((p) => [p.plan ?? p.code, p.name, formatNaira(p.amountKobo ?? 0), p.durationDays ?? "season"])}
                />
                <div className="row">
                  <Field label="Weekly pass (kobo)" value={weeklyKobo} onChange={(e) => setWeeklyKobo(e.currentTarget.value)} />
                  <Button onClick={() => void saveWeekly.run()} busy={saveWeekly.busy} disabled={!weeklyKobo}>
                    Save weekly
                  </Button>
                </div>
                <div className="row">
                  <Field label="Season pass (kobo)" value={seasonKobo} onChange={(e) => setSeasonKobo(e.currentTarget.value)} />
                  <Button onClick={() => void saveSeason.run()} busy={saveSeason.busy} disabled={!seasonKobo}>
                    Save season
                  </Button>
                </div>
                {saveWeekly.error || saveSeason.error ? <Banner kind="error" text={saveWeekly.error ?? saveSeason.error ?? ""} /> : null}
              </Card>
              <Card title="Seasons">
                <Table
                  headers={["Exam", "Starts", "Ends", "Early bird until"]}
                  rows={seasons.map((s) => [s.exam ?? s.examCode, s.startsOn, s.endsOn, s.earlyBirdUntil ?? "—"])}
                />
                <Select label="Exam" value={seasonExam} onChange={(e) => setSeasonExam(e.currentTarget.value)}>
                  <option value="UTME">UTME</option>
                  <option value="WASSCE">WASSCE</option>
                </Select>
                <Field label="Starts on" value={seasonStart} onChange={(e) => setSeasonStart(e.currentTarget.value)} />
                <Field label="Ends on" value={seasonEnd} onChange={(e) => setSeasonEnd(e.currentTarget.value)} />
                <Field label="Early-bird last day" value={earlyUntil} onChange={(e) => setEarlyUntil(e.currentTarget.value)} />
                <Field label="Early-bird price (kobo)" value={earlyPrice} onChange={(e) => setEarlyPrice(e.currentTarget.value)} />
                {makeSeason.error ? <Banner kind="error" text={makeSeason.error} /> : null}
                <Button onClick={() => void makeSeason.run()} busy={makeSeason.busy}>
                  Add season
                </Button>
              </Card>
            </>
          );
        }}
      </Load>

      <Card title="New coupon">
        <Field label="Code" value={couponCode} onChange={(e) => setCouponCode(e.currentTarget.value)} />
        <Field label="Percent off" value={couponValue} onChange={(e) => setCouponValue(e.currentTarget.value)} />
        {makeCoupon.error ? <Banner kind="error" text={makeCoupon.error} /> : null}
        <Button onClick={() => void makeCoupon.run()} busy={makeCoupon.busy} disabled={couponCode.trim().length < 3}>
          Create coupon
        </Button>
      </Card>
      <Load state={coupons}>
        {(c) => {
          const rows: Doc[] = Array.isArray(c) ? c : c.coupons ?? [];
          return (
            <Card title="Coupons">
              <Table headers={["Code", "Kind", "Value", "Active"]} rows={rows.map((x) => [x.code ?? x.codeHint ?? x.id, x.kind, x.value, String(x.active ?? true)])} />
            </Card>
          );
        }}
      </Load>

      <Card title="Voucher batch">
        <p className="muted">Plain codes appear once. Copy them immediately for the print vendor or reseller.</p>
        <Field label="Batch name" value={batchName} onChange={(e) => setBatchName(e.currentTarget.value)} />
        <Field label="How many codes" value={batchQty} onChange={(e) => setBatchQty(e.currentTarget.value)} />
        {makeBatch.error ? <Banner kind="error" text={makeBatch.error} /> : null}
        <Button onClick={() => void makeBatch.run()} busy={makeBatch.busy}>
          Generate codes
        </Button>
        {plainCodes ? (
          <pre className="small">{plainCodes.join("\n")}</pre>
        ) : null}
      </Card>
      <Load state={batches}>
        {(b) => {
          const rows: Doc[] = Array.isArray(b) ? b : b.batches ?? [];
          return (
            <Card title="Batches">
              <Table headers={["Name", "Qty", "Plan"]} rows={rows.map((x) => [x.name, x.quantity ?? x.qty, x.plan])} />
            </Card>
          );
        }}
      </Load>

      <Card title="Grant a pass">
        <Field label="Student id" value={grantStudent} onChange={(e) => setGrantStudent(e.currentTarget.value)} help="From Support search." />
        <Field label="Reason" value={grantReason} onChange={(e) => setGrantReason(e.currentTarget.value)} />
        {grant.error ? <Banner kind="error" text={grant.error} /> : null}
        <Button onClick={() => void grant.run()} busy={grant.busy} disabled={grantStudent.length < 8 || grantReason.length < 3}>
          Grant weekly pass (UTME)
        </Button>
      </Card>

      <Card title="Refund">
        <Field label="Payment reference" value={refundRef} onChange={(e) => setRefundRef(e.currentTarget.value)} />
        <Field label="Reason" value={refundReason} onChange={(e) => setRefundReason(e.currentTarget.value)} />
        {refund.error ? <Banner kind="error" text={refund.error} /> : null}
        <Button kind="danger" onClick={() => void refund.run()} busy={refund.busy} disabled={refundRef.length < 8 || refundReason.length < 3}>
          Refund
        </Button>
      </Card>

      <Load state={payments}>
        {(p) => {
          const rows: Doc[] = Array.isArray(p) ? p : p.payments ?? p.items ?? [];
          return (
            <Card title="Recent payments">
              <Table
                headers={["Reference", "Status", "Amount", "Student"]}
                rows={rows.map((x) => [x.reference, x.status, formatNaira(x.amountKobo ?? x.expectedAmountKobo ?? 0), x.studentNickname ?? x.student_id ?? "—"])}
              />
            </Card>
          );
        }}
      </Load>
      <Load state={commission}>
        {(c) => (
          <Card title="Reseller commission">
            <pre className="small">{JSON.stringify(c, null, 2)}</pre>
          </Card>
        )}
      </Load>
      <Load state={invoices}>
        {(inv) => (
          <Card title="School invoices / licences">
            <pre className="small">{JSON.stringify(inv, null, 2)}</pre>
          </Card>
        )}
      </Load>
    </div>
  );
}
