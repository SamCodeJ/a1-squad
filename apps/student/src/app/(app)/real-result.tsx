import * as ImagePicker from "expo-image-picker";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../lib/api";
import { EXAM_LABEL, useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Card, Field, Load, Pill, Screen, Section, T, Title } from "../../ui";

type Slip = { contentType: "image/jpeg" | "image/png" | "image/webp"; dataBase64: string; name: string };

export default function RealResult() {
  const status = useAsync(() => api.realResults.mine(), []);
  return (
    <Screen onRefresh={status.reload}>
      <Title text="My real result" />
      <T tone="secondary">
        When the results are out, you can send us what you really got. We check the photo of your result slip, then delete the photo. Everyone who sends a verified result gets the same reward, whatever the score.
      </T>
      <Load state={status}>
        {(s) => (
          <>
            {!s.consent ? <ConsentCard onDone={status.reload} /> : null}
            {s.exams.length === 0 ? <T tone="secondary">Add an exam in your profile first.</T> : null}
            {s.exams.map((e: Doc) => (
              <ExamResult key={`${e.exam}-${e.year}`} e={e} consent={s.consent} onDone={status.reload} />
            ))}
          </>
        )}
      </Load>
    </Screen>
  );
}

function ConsentCard({ onDone }: { onDone: () => Promise<void> }) {
  const grant = useAction(async () => {
    await api.realResults.consent();
    await onDone();
  });
  return (
    <Card>
      <T bold>Before you send anything</T>
      <T tone="secondary">
        Your result and slip are personal. We use the result to check how accurate our predictions are, and we never show it to anyone else. You can take back this permission at any time. If you are under 18, a parent or guardian must agree first.
      </T>
      {grant.error ? <T tone="error">{grant.error}</T> : null}
      <Button label="I agree" onPress={() => void grant.run()} busy={grant.busy} />
    </Card>
  );
}

function ExamResult({ e, consent, onDone }: { e: Doc; consent: boolean; onDone: () => Promise<void> }) {
  const { exams } = useExams();
  const subjects = exams.find((x) => x.exam === e.exam)?.subjects ?? [];
  const graded = e.exam === "WASSCE" || e.exam === "NECO";
  const [overall, setOverall] = useState("");
  const [grades, setGrades] = useState<Record<string, string>>({});
  const [slip, setSlip] = useState<Slip | null>(null);

  const pick = useAction(async () => {
    const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], base64: true, quality: 0.6, allowsMultipleSelection: false });
    if (r.canceled) return;
    const a = r.assets[0]!;
    if (!a.base64) throw new Error("no data");
    const type = a.mimeType === "image/png" || a.mimeType === "image/webp" ? a.mimeType : "image/jpeg";
    setSlip({ contentType: type, dataBase64: a.base64, name: a.fileName ?? "result slip" });
  });
  const send = useAction(async () => {
    if (!slip) return;
    await api.realResults.submit({
      exam: e.exam,
      overallScore: graded ? undefined : Number(overall),
      subjects: graded ? Object.entries(grades).filter(([, g]) => g).map(([subject, grade]) => ({ subject, grade: grade.toUpperCase() })) : undefined,
      consentConfirmed: true,
      slip: { contentType: slip.contentType, dataBase64: slip.dataBase64 },
    });
    setSlip(null);
    await onDone();
  });
  const ready = !!slip && (graded ? Object.values(grades).some((g) => /^[A-Fa-f][1-9]$/.test(g)) : /^\d{1,3}$/.test(overall));

  return (
    <Section title={`${EXAM_LABEL[e.exam as keyof typeof EXAM_LABEL]} ${e.year}`}>
      {e.submission ? (
        <Card>
          <Pill text={e.submission.status === "verified" ? "Verified" : "Waiting for a check"} icon={e.submission.status === "verified" ? "✓" : "…"} />
          {e.submission.status === "verified" ? <T tone="secondary">Thank you! Your reward of {e.reward.days} days has been added.</T> : <T tone="secondary">We will check it soon.</T>}
        </Card>
      ) : !e.open ? (
        <T tone="secondary">{e.resultsReleasedOn ? `Results come out on ${e.resultsReleasedOn}.` : "The results have not been released yet. Come back when they are out."}</T>
      ) : (
        <Card>
          <T tone="secondary">Reward for a verified result: {e.reward.days} days of access.</T>
          {e.rejected?.length ? <Banner text="Your last submission could not be verified. You can send it again with a clearer photo." /> : null}
          {graded ? (
            subjects.map((s: string) => (
              <Field key={s} label={`${s.replace(/_/g, " ")} grade`} value={grades[s] ?? ""} onChangeText={(v) => setGrades({ ...grades, [s]: v.toUpperCase().slice(0, 2) })} autoCapitalize="characters" maxLength={2} placeholder="e.g. B3" />
            ))
          ) : (
            <Field label="Your overall score" value={overall} onChangeText={(v) => setOverall(v.replace(/\D/g, ""))} keyboardType="number-pad" maxLength={3} />
          )}
          <Button label={slip ? `Photo chosen: ${slip.name}` : "Choose a photo of your result slip"} kind="secondary" onPress={() => void pick.run()} busy={pick.busy} />
          <T variant="small" tone="secondary">Cover nothing: we need to see the exam name, your score and the slip. The photo is deleted once we have checked it.</T>
          {pick.error || send.error ? <T tone="error">{pick.error ?? send.error}</T> : null}
          <Button label="Send my result" onPress={() => void send.run()} busy={send.busy} disabled={!consent || !ready} />
          {!consent ? <T variant="small" tone="secondary">Agree above first.</T> : null}
        </Card>
      )}
    </Section>
  );
}
