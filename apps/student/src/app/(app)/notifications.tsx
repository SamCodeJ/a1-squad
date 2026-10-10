import { useRouter } from "expo-router";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { routeFor } from "../../lib/push";
import { useAsync } from "../../lib/hooks";
import { Card, Empty, Load, Pill, Screen, T, Title } from "../../ui";

export default function Inbox() {
  const router = useRouter();
  const inbox = useAsync(() => api.notifications.inbox(), []);

  const open = async (n: Doc) => {
    if (!n.read) {
      await api.notifications.markRead(n.id).catch(() => undefined);
      void inbox.reload();
    }
    router.push(routeFor(n.data) as never);
  };

  return (
    <Screen onRefresh={() => inbox.reload()}>
      <Title text="Messages" />
      <Load state={inbox}>
        {(d) =>
          d.items.length === 0 ? (
            <Empty title="Nothing here yet" body="Reminders, streak alerts and results will show up here." />
          ) : (
            d.items.map((n: Doc) => (
              <Card key={n.id} onPress={() => void open(n)} label={`${n.title}. ${n.read ? "" : "New. "}${n.body}`}>
                {!n.read ? <Pill text="New" fill="primary" on="onPrimary" icon="●" /> : null}
                <T bold>{n.title}</T>
                <T tone="secondary">{n.body}</T>
                <T variant="small" tone="secondary">
                  {new Date(n.sentAt).toLocaleString()}
                </T>
              </Card>
            ))
          )
        }
      </Load>
    </Screen>
  );
}
