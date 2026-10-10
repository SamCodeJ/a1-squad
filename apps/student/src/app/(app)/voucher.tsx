import { useRouter } from "expo-router";
import { useState } from "react";
import { api } from "../../lib/api";
import { EXAM_LABEL, useExams } from "../../lib/exams";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Card, Field, Screen, T, Title } from "../../ui";

export default function Voucher() {
  const router = useRouter();
  const { current } = useExams();
  const [code, setCode] = useState("");
  const [done, setDone] = useState<{ plan: string; exam: string; expiresAt: string } | null>(null);
  const redeem = useAction(async () => {
    const r = await api.billing.redeemVoucher(code.trim(), current?.exam);
    setDone(r);
  });

  return (
    <Screen>
      <Title text="Voucher card" />
      {done ? (
        <>
          <Banner text={`Done! Your ${done.plan} pass for ${EXAM_LABEL[done.exam as keyof typeof EXAM_LABEL] ?? done.exam} is active until ${String(done.expiresAt).slice(0, 10)}.`} />
          <Button label="Start practising" onPress={() => router.replace("/(app)/(tabs)")} />
        </>
      ) : (
        <Card>
          <T tone="secondary">Scratch the card and type the code exactly as printed. Spaces and dashes do not matter.</T>
          <Field label="Voucher code" value={code} onChangeText={setCode} autoCapitalize="characters" autoCorrect={false} />
          {redeem.error ? <T tone="error">{redeem.error}</T> : null}
          <Button label="Use this code" onPress={() => void redeem.run()} busy={redeem.busy} disabled={code.trim().length < 6} />
        </Card>
      )}
    </Screen>
  );
}
