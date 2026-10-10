"use client";

import { Shell } from "../../ui/Shell";
import { api } from "../../lib/api";
import { useAsync } from "../../lib/hooks";
import { Card, Load } from "../../ui/ui";

export default function Reseller() {
  const vouchers = useAsync(() => api.reseller.vouchers(), []);
  const commission = useAsync(() => api.reseller.commission(), []);
  return (
    <Shell title="Reseller" nav={[{ href: "/reseller", label: "Vouchers" }]} allow={["reseller"]}>
      <div className="stack">
        <Load state={vouchers}>{(v) => <Card title="Vouchers"><pre className="small">{JSON.stringify(v, null, 2)}</pre></Card>}</Load>
        <Load state={commission}>{(c) => <Card title="Commission"><pre className="small">{JSON.stringify(c, null, 2)}</pre></Card>}</Load>
      </div>
    </Shell>
  );
}
