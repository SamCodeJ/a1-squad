import { useRouter } from "expo-router";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { EXAM_LABEL, useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, ExamSwitch, Field, Load, Loading, Pill, Row, Screen, Section, T, Title } from "../../ui";

export const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;

const WHAT: Record<string, string[]> = {
  weekly: ["Unlimited practice questions", "Full explanations", "Full mock exams for this week", "Revenge rounds and mistake bank"],
  season: ["Everything in the weekly pass, all season", "Predicted score and readiness check", "Full topic report with time management", "Best value"],
};

export default function Plans() {
  const router = useRouter();
  const { current } = useExams();
  const exam = current?.exam;
  const catalog = useAsync(() => (exam ? api.billing.plans(exam) : Promise.resolve(null)), [exam]);
  const mine = useAsync(() => api.billing.me(exam), [exam]);
  const [coupon, setCoupon] = useState("");
  const [quote, setQuote] = useState<{ plan: "weekly" | "season"; q: Doc } | null>(null);

  const getQuote = useAction(async (plan: "weekly" | "season") => {
    if (!exam) return;
    const q = await api.billing.quote({ plan, exam, coupon: coupon.trim() || undefined });
    setQuote({ plan, q });
  });
  const pay = useAction(async (plan: "weekly" | "season") => {
    if (!exam) return;
    const c = await api.billing.checkout({ plan, exam, coupon: coupon.trim() || undefined });
    router.push({ pathname: "/(app)/pay", params: { reference: c.reference, url: c.checkoutUrl, amount: String(c.amountKobo) } });
  });

  if (!exam) return <Loading />;
  return (
    <Screen onRefresh={catalog.reload}>
      <Title text="Passes" />
      <ExamSwitch />
      <Load state={mine}>
        {(m) => (
          <Banner
            text={
              m.plan === "free"
                ? "You are on the free plan: a daily set of practice questions and one full mock a month."
                : `You have a ${m.plan} pass${m.passes[0] ? ` until ${String(m.passes[0].expiresAt).slice(0, 10)}` : ""}.`
            }
          />
        )}
      </Load>

      <Load state={catalog}>
        {(c) =>
          !c ? null : (
            <>
              {c.passes.map((p) => (
                <Card key={p.plan}>
                  <Row style={{ justifyContent: "space-between" }}>
                    <T variant="title">{p.name}</T>
                    {p.earlyBird ? <Pill text="Early bird" fill="accentGold" on="onAccentGold" /> : null}
                  </Row>
                  <Row>
                    <T variant="headline">{naira(p.priceKobo)}</T>
                    {p.regularPriceKobo && p.regularPriceKobo > p.priceKobo ? (
                      <T tone="secondary" style={{ textDecorationLine: "line-through" }}>
                        {naira(p.regularPriceKobo)}
                      </T>
                    ) : null}
                  </Row>
                  <T tone="secondary">
                    For {EXAM_LABEL[c.exam]}
                    {p.days ? ` · ${p.days} days` : ""}
                    {p.endsOn ? ` · until ${p.endsOn}` : ""}
                  </T>
                  {(WHAT[p.plan] ?? []).map((w) => (
                    <T key={w}>✓ {w}</T>
                  ))}
                  {p.available ? (
                    <Button label={`Get the ${p.name}`} kind={p.plan === "season" ? "energy" : "primary"} busy={getQuote.busy} onPress={() => void getQuote.run(p.plan)} />
                  ) : (
                    <T tone="secondary">Not on sale right now.</T>
                  )}
                  {quote?.plan === p.plan ? (
                    <Card>
                      <T bold>{quote.q.summary}</T>
                      <T tone="secondary">You pay {naira(quote.q.netKobo)}. Access until {String(quote.q.accessUntil).slice(0, 10)}.</T>
                      {quote.q.upgradeCreditKobo > 0 ? <T tone="secondary">Credit for your current pass: {naira(quote.q.upgradeCreditKobo)}.</T> : null}
                      <Button label={`Pay ${naira(quote.q.netKobo)}`} busy={pay.busy} onPress={() => void pay.run(p.plan)} />
                    </Card>
                  ) : null}
                </Card>
              ))}
              {getQuote.error || pay.error ? <T tone="error">{getQuote.error ?? pay.error}</T> : null}
              <T variant="small" tone="secondary">{c.upgradeCreditNote}</T>
            </>
          )
        }
      </Load>

      <Section title="Have a code?">
        <Card>
          <Field label="Coupon code" value={coupon} onChangeText={setCoupon} autoCapitalize="characters" autoCorrect={false} help="Enter it, then choose a pass. The price updates." />
        </Card>
        <Card onPress={() => router.push("/(app)/voucher")} label="Use a voucher card">
          <T bold>Have a voucher card?</T>
          <T tone="secondary">Scratch it, type the code and your pass starts at once.</T>
        </Card>
      </Section>
    </Screen>
  );
}
