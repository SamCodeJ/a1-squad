"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { Banner, Button, Card } from "../../../ui/ui";

function Return() {
  const params = useSearchParams();
  const reference = params.get("reference") ?? "";
  const [status, setStatus] = useState<string>("checking");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!reference) {
      setStatus("missing");
      return;
    }
    void api.billing
      .verify(reference)
      .then((r) => setStatus((r as { status?: string }).status ?? "checked"))
      .catch((e) => {
        setError(e instanceof Error ? e.message : "We could not confirm the payment yet.");
        setStatus("retry");
      });
  }, [reference]);

  return (
    <div className="hero stack">
      <Card title="Payment">
        {status === "checking" ? <p>Confirming with the payment provider…</p> : null}
        {status === "missing" ? <Banner kind="error" text="No payment reference on this page." /> : null}
        {error ? <Banner kind="error" text={error} /> : null}
        {status !== "checking" && status !== "missing" ? <p>Status: {status}. If this still says pending, wait a minute and open your receipts in the app.</p> : null}
        <Button kind="secondary" onClick={() => (window.location.href = "/")}>
          Home
        </Button>
      </Card>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<p className="pad muted">Opening…</p>}>
      <Return />
    </Suspense>
  );
}
