import { useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { saveFile } from "../../lib/files";
import { shareText } from "../../lib/links";
import { useAction, useAsync } from "../../lib/hooks";
import { useExams } from "../../lib/exams";
import { Banner, Button, Card, Chip, Load, Row, Screen, Section, T, Title } from "../../ui";

type Kind = "drill_score" | "mock_improvement" | "streak_milestone" | "badge";
type Field = "score" | "improvement" | "streak" | "badge_name";
const KINDS: { kind: Kind; label: string; field: Field; fieldLabel: string }[] = [
  { kind: "drill_score", label: "My practice score", field: "score", fieldLabel: "Show my score" },
  { kind: "mock_improvement", label: "How much I improved", field: "improvement", fieldLabel: "Show my improvement" },
  { kind: "streak_milestone", label: "My streak", field: "streak", fieldLabel: "Show my streak" },
  { kind: "badge", label: "A badge I earned", field: "badge_name", fieldLabel: "Show the badge name" },
];

/** Nothing is posted. The student sees a preview, ticks what to show, and chooses where to send it. */
export default function Share() {
  const { sessionId } = useLocalSearchParams<{ sessionId?: string }>();
  const { current } = useExams();
  const [kind, setKind] = useState<Kind>("drill_score");
  const [show, setShow] = useState(false);
  const [withChallenge, setWithChallenge] = useState(false);
  const [card, setCard] = useState<Doc | null>(null);
  const k = KINDS.find((x) => x.kind === kind)!;
  const mine = useAsync(() => api.sharing.myChallenges(), []);

  const make = useAction(async () => {
    const c = await api.sharing.createShareCard({
      kind,
      fields: show ? [k.field] : [],
      sessionId: sessionId ? String(sessionId) : undefined,
      withChallenge: withChallenge && kind === "drill_score" && !!sessionId,
    });
    setCard(c);
  });
  const send = useAction(async () => {
    if (card) await shareText(card.shareText);
  });
  const image = useAction(async () => {
    if (!card) return;
    const f = await api.sharing.shareCardImage(card.id, "whatsapp_status");
    await saveFile(f.bytes, "a1-squad-card.svg", f.contentType);
  });
  const challenge = useAction(async () => {
    if (!current) return;
    const c = await api.sharing.createChallenge({ sessionId: sessionId ? String(sessionId) : undefined, exam: current.exam, showScore: show });
    await shareText(`Can you beat me on A1 Squad? ${c.url}`);
    await mine.reload();
  });

  return (
    <Screen>
      <Title text="Share" />
      <Banner text="Nothing is shared unless you tap Send. Cards show your nickname only, never your name or school." />
      <Section title="What do you want to share?">
        <Row wrap>
          {KINDS.map((x) => (
            <Chip key={x.kind} label={x.label} selected={kind === x.kind} onPress={() => (setKind(x.kind), setCard(null), setShow(false))} />
          ))}
        </Row>
        <Chip label={k.fieldLabel} selected={show} onPress={() => (setShow(!show), setCard(null))} />
        {kind === "drill_score" && sessionId ? <Chip label="Add a challenge link: friends can play without signing up" selected={withChallenge} onPress={() => (setWithChallenge(!withChallenge), setCard(null))} /> : null}
        {make.error ? <T tone="error">{make.error}</T> : null}
        <Button label="Preview my card" onPress={() => void make.run()} busy={make.busy} />
      </Section>

      {card ? (
        <Card>
          <T variant="small" tone="secondary">Preview</T>
          <T variant="headline">{card.card.name}</T>
          {Object.entries(card.card.fields as Record<string, string | number>).map(([f, v]) => (
            <T key={f} variant="title">
              {String(v)}
            </T>
          ))}
          <T tone="secondary">{card.card.brandLine}</T>
          <T variant="small" tone="secondary">The message that goes with it:</T>
          <T>{card.shareText}</T>
          <Button label="Send (WhatsApp, Instagram, TikTok...)" onPress={() => void send.run()} busy={send.busy} />
          <Button label="Save the picture" kind="secondary" onPress={() => void image.run()} busy={image.busy} />
          {image.error || send.error ? <T tone="error">{image.error ?? send.error}</T> : null}
        </Card>
      ) : null}

      <Section title="Challenge your friends">
        <Card>
          <T tone="secondary">Make a link to a set of questions. Anyone can play without an account and see if they beat you.</T>
          {challenge.error ? <T tone="error">{challenge.error}</T> : null}
          <Button label="Make a challenge link" kind="secondary" onPress={() => void challenge.run()} busy={challenge.busy} />
        </Card>
        <Load state={mine}>
          {(m) =>
            m.challenges.slice(0, 5).map((c: Doc) => (
              <Card key={c.id}>
                <T bold>{c.title}</T>
                <T tone="secondary">
                  {c.played} played{c.beatYou != null ? ` · ${c.beatYou} beat you` : ""} · {c.active ? "live" : "ended"}
                </T>
                {c.active ? <Button label="Share the link again" kind="ghost" small onPress={() => void shareText(`Can you beat me on A1 Squad? ${c.url}`)} /> : null}
              </Card>
            ))
          }
        </Load>
      </Section>
    </Screen>
  );
}
