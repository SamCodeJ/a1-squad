"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Doc } from "@a1/client";
import { api } from "../../../lib/api";
import { STUDENT_WEB_URL } from "../../../lib/config";
import { useAction, useAsync } from "../../../lib/hooks";
import { Banner, Button, Card, Load } from "../../../ui/ui";
import { MathPreview } from "../../../ui/MathPreview";

export default function Challenge() {
  const { token } = useParams<{ token: string }>();
  const info = useAsync(() => api.sharing.publicChallenge(token), [token]);
  const [play, setPlay] = useState<Doc | null>(null);
  const [answers, setAnswers] = useState<Record<string, number | null>>({});
  const [result, setResult] = useState<Doc | null>(null);

  const start = useAction(async () => {
    const p = await api.sharing.startPublicPlay(token);
    setPlay(p);
  });
  const submit = useAction(async () => {
    if (!play) return;
    const r = await api.sharing.submitPublicPlay(token, play.playId, {
      playToken: play.playToken,
      answers: (play.questions as { id: string }[]).map((q) => ({ questionId: q.id, selectedPosition: answers[q.id] ?? null })),
    });
    setResult(r);
  });

  return (
    <div className="hero stack">
      <h1>Challenge</h1>
      <Load state={info}>
        {(c) => (
          <>
            <p>
              {c.challengerNickname} set {c.questionCount} questions.
              {c.challengerScore != null ? ` Their score: ${c.challengerScore}.` : ""}
            </p>
            {!play && !result ? (
              <>
                {start.error ? <Banner kind="error" text={start.error} /> : null}
                <Button onClick={() => void start.run()} busy={start.busy}>
                  Play (no account needed)
                </Button>
              </>
            ) : null}
          </>
        )}
      </Load>

      {play && !result ? (
        <div className="stack">
          {(play.questions as { id: string; stem: string; options: string[] }[]).map((q, i) => (
            <Card key={q.id} title={`Question ${i + 1}`}>
              <MathPreview text={q.stem} />
              <div className="stack">
                {q.options.map((o, idx) => (
                  <label key={idx} className="row">
                    <input type="radio" name={q.id} checked={answers[q.id] === idx} onChange={() => setAnswers((a) => ({ ...a, [q.id]: idx }))} />
                    <MathPreview text={o} />
                  </label>
                ))}
              </div>
            </Card>
          ))}
          {submit.error ? <Banner kind="error" text={submit.error} /> : null}
          <Button onClick={() => void submit.run()} busy={submit.busy}>
            Submit
          </Button>
        </div>
      ) : null}

      {result ? (
        <Card title="Your result">
          <p>
            You scored {result.score}. {result.challengerScore != null ? `Challenger: ${result.challengerScore}.` : ""}
          </p>
          <p>
            Create a free account to keep this result and practise more.{" "}
            <Link href={`${STUDENT_WEB_URL}`}>Open the student app</Link>
          </p>
        </Card>
      ) : null}
    </div>
  );
}
