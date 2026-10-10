import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { api } from "../../lib/api";
import { openLink } from "../../lib/links";
import { useAction } from "../../lib/hooks";
import { Banner, Button, Card, Screen, T, Title } from "../../ui";
import { naira } from "./plans";

/** The payment page opens in the browser. When the student comes back, we ask the server (never the phone) whether it went through. */
export default function Pay() {
  const { reference, url, amount } = useLocalSearchParams<{ reference: string; url: string; amount: string }>();
  const router = useRouter();
  const [state, setState] = useState<"waiting" | "paid" | "failed">("waiting");
  const opened = useRef(false);

  const check = useAction(async () => {
    const r = await api.billing.verify(String(reference));
    if (r.status === "success" || r.status === "paid" || r.status === "succeeded") setState("paid");
    else if (r.status === "failed" || r.status === "abandoned") setState("failed");
    return r;
  });

  useEffect(() => {
    if (!opened.current && url) {
      opened.current = true;
      void openLink(String(url));
    }
  }, [url]);

  // coming back from the browser: look straight away
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && state === "waiting") void check.run();
    });
    return () => sub.remove();
  }, [state, check]);

  return (
    <Screen>
      <Title text="Payment" />
      {state === "paid" ? (
        <>
          <Banner text="Payment received. Your pass is active. Thank you!" />
          <Button label="Start practising" onPress={() => router.replace("/(app)/(tabs)")} />
          <Button label="See my receipt" kind="secondary" onPress={() => router.push({ pathname: "/(app)/receipt", params: { reference: String(reference) } })} />
        </>
      ) : (
        <>
          <Card>
            <T bold>Amount: {amount ? naira(Number(amount)) : ""}</T>
            <T tone="secondary">A payment page opened in your browser. Pay there, then come back here.</T>
            <T variant="small" tone="secondary">Reference: {reference}</T>
          </Card>
          {state === "failed" ? <Banner text="That payment did not go through. You were not charged for a failed payment. You can try again." tone="error" /> : null}
          {check.error ? <T tone="error">{check.error}</T> : null}
          <Button label="I have paid, check now" busy={check.busy} onPress={() => void check.run()} />
          {url ? <Button label="Open the payment page again" kind="secondary" onPress={() => void openLink(String(url))} /> : null}
          <Button label="Back" kind="ghost" onPress={() => router.back()} />
        </>
      )}
    </Screen>
  );
}
