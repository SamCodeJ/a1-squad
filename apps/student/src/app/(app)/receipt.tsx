import { useLocalSearchParams } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Card, Load, Row, Screen, T, Title } from "../../ui";
import { naira } from "./plans";

export default function Receipt() {
  const { reference } = useLocalSearchParams<{ reference: string }>();
  const state = useAsync(() => api.billing.receipt(String(reference)), [reference]);
  return (
    <Screen>
      <Title text="Receipt" />
      <Load state={state}>
        {(r) => (
          <Card>
            <T variant="title">Receipt {r.receiptNo}</T>
            <T tone="secondary">Paid {String(r.paidAt).slice(0, 10)} · {r.gateway}</T>
            {r.lines.map((l: Doc) => (
              <Row key={l.label} style={{ justifyContent: "space-between" }}>
                <T style={{ flex: 1 }}>{l.label}</T>
                <T bold>{l.amountKobo < 0 ? `-${naira(-l.amountKobo)}` : naira(l.amountKobo)}</T>
              </Row>
            ))}
            <Row style={{ justifyContent: "space-between" }}>
              <T bold>Total paid</T>
              <T bold>{naira(r.totalKobo)}</T>
            </Row>
            {r.refundedKobo > 0 ? <T tone="secondary">Refunded: {naira(r.refundedKobo)}</T> : null}
            <T variant="small" tone="secondary">Reference: {r.reference}</T>
          </Card>
        )}
      </Load>
    </Screen>
  );
}
