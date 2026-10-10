import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Card, Empty, Load, Pill, Row, Screen, T, Title } from "../../ui";
import { naira } from "./plans";

const STATUS: Record<string, { text: string; icon: string }> = {
  success: { text: "Paid", icon: "✓" },
  pending: { text: "Waiting", icon: "…" },
  failed: { text: "Failed", icon: "✕" },
  flagged: { text: "Being checked", icon: "!" },
};

export default function Payments() {
  const router = useRouter();
  const list = useAsync(() => api.billing.payments(), []);
  return (
    <Screen onRefresh={list.reload}>
      <Title text="My payments" />
      <Load state={list}>
        {(d) =>
          d.payments.length === 0 ? (
            <Empty title="No payments yet" />
          ) : (
            d.payments.map((p: Doc) => {
              const s = STATUS[p.status] ?? { text: p.status, icon: "" };
              return (
                <Card
                  key={p.reference}
                  label={`${naira(p.amountKobo)}, ${s.text}`}
                  onPress={() => router.push({ pathname: p.status === "success" ? "/(app)/receipt" : "/(app)/pay", params: { reference: p.reference } })}
                >
                  <Row style={{ justifyContent: "space-between" }}>
                    <T bold>{naira(p.amountKobo)}</T>
                    <Pill text={s.text} icon={s.icon} />
                  </Row>
                  <T tone="secondary">
                    {p.exam ?? ""} {p.plan}
                  </T>
                  <T variant="small" tone="secondary">
                    {String(p.createdAt ?? "").slice(0, 10)}
                  </T>
                </Card>
              );
            })
          )
        }
      </Load>
    </Screen>
  );
}
