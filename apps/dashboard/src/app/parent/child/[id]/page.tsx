"use client";

import { useParams } from "next/navigation";
import { api } from "../../../../lib/api";
import { useAction, useAsync } from "../../../../lib/hooks";
import { Banner, Button, Card, Load } from "../../../../ui/ui";

export default function Child() {
  const { id } = useParams<{ id: string }>();
  const overview = useAsync(() => api.parent.overview(id), [id]);
  const grant = useAction(async () => {
    await api.parent.consent(id, true);
    await overview.reload();
  });
  const share = useAction(async () => {
    await api.parent.allowSchoolSharing(id);
    await overview.reload();
  });

  return (
    <div className="stack">
      <Load state={overview}>
        {(o) => (
          <>
            <Card title="This week">
              <pre className="small">{JSON.stringify(o, null, 2)}</pre>
            </Card>
            <Card title="Consent">
              <p className="muted">You can confirm the account and allow weekly reports or school sharing.</p>
              {grant.error || share.error ? <Banner kind="error" text={grant.error ?? share.error ?? ""} /> : null}
              <div className="row">
                <Button onClick={() => void grant.run()} busy={grant.busy}>
                  Confirm account + weekly reports
                </Button>
                <Button kind="secondary" onClick={() => void share.run()} busy={share.busy}>
                  Allow school to see progress
                </Button>
              </div>
            </Card>
          </>
        )}
      </Load>
    </div>
  );
}
