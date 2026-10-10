"use client";

import { Doc } from "@a1/client";
import { formatNaira } from "@a1/core/client";
import { api } from "../../../lib/api";
import { useAsync } from "../../../lib/hooks";
import { Button, Card, Load } from "../../../ui/ui";

export default function Billing() {
  const licences = useAsync(() => api.school.licences(), []);
  const invoices = useAsync(() => api.school.invoices(), []);
  return (
    <div className="stack">
      <Load state={licences}>{(l) => <Card title="Licences"><pre className="small">{JSON.stringify(l, null, 2)}</pre></Card>}</Load>
      <Load state={invoices}>
        {(list) => {
          const rows = Array.isArray(list) ? list : (list as { invoices?: Doc[] }).invoices ?? [];
          return rows.map((i: Doc) => (
            <Card key={i.id} title={`Invoice ${i.id}`}>
              <p>{i.amountKobo != null ? formatNaira(i.amountKobo) : ""} · {i.status}</p>
              <Button kind="secondary" onClick={() => void api.school.payInvoice(i.id)}>
                Pay
              </Button>
            </Card>
          ));
        }}
      </Load>
    </div>
  );
}
