import { useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AnswerQueue, ApiError, DrillFeedback, QuestionView, SessionPaper } from "@a1/client";
import { MIN_TOUCH_TARGET_DP, spacing } from "@a1/theme";
import { api } from "../lib/api";
import { messageOf } from "../lib/hooks";
import { kv } from "../lib/storage";
import { rememberNewBadges } from "../lib/transient";
import { useTheme } from "../lib/theme";
import { AnswerBadge, Banner, Button, Card, Loading, MathText, ReportQuestion, Row, T } from "../ui";
import { Calculator } from "./Calculator";

/**
 * The exam player, for diagnostics, full mocks and drills.
 *
 *  - Mocks look like the real CBT: question + options, subject tabs, a question
 *    panel (answered / flagged / not answered, with symbols as well as colour),
 *    flag for review, a timer driven by the SERVER's remaining time, pause, and a
 *    submit confirmation.
 *  - Every answer is saved on the phone first and sent in batches (see AnswerQueue),
 *    so a dropped connection never loses work. Time is counted by the server: if the
 *    phone dies the test is still scored from the saved answers.
 *  - Drills show the right answer and an explanation straight after each answer.
 *  - The answer key never reaches the phone before the student answers.
 */

/**
 * Subjects that get the on-screen calculator. [CONFIRM]: the real rule per subject is kept in the exam
 * settings and is still marked for confirmation against current JAMB/WAEC screens; this is the generic layout.
 */
const CALCULATOR_SUBJECTS = new Set(["mathematics", "physics", "chemistry", "further_mathematics", "accounting", "economics"]);

const LETTERS = ["A", "B", "C", "D", "E"];
const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

interface Local {
  position: number | null;
  flagged: boolean;
}

export function Player({ sessionId }: { sessionId: string }) {
  const router = useRouter();
  const { theme } = useTheme();
  const insets = useSafeAreaInsets();

  const [paper, setPaper] = useState<SessionPaper | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, Local>>({});
  const [feedback, setFeedback] = useState<Record<string, DrillFeedback>>({});
  const [index, setIndex] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null);
  const [paused, setPaused] = useState(false);
  const [panel, setPanel] = useState(false);
  const [calc, setCalc] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [leave, setLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<"saved" | "waiting">("saved");

  const queue = useRef<AnswerQueue | null>(null);
  const deadline = useRef<number | null>(null);
  const shownAt = useRef(Date.now());
  const spent = useRef<Record<string, number>>({});
  const submitting = useRef(false);

  const questions: QuestionView[] = useMemo(() => paper?.questions ?? [], [paper]);
  const kind = paper?.session.kind;
  const isDrill = kind === "drill";
  const current = questions[index];

  // ---------------------------------------------------------------- loading and resuming

  const setClock = useCallback((remaining: number | null) => {
    deadline.current = remaining === null ? null : Date.now() + remaining * 1000;
    setSecondsLeft(remaining);
  }, []);

  const load = useCallback(async () => {
    try {
      const p = await api.sessions.get(sessionId);
      if (p.session.status !== "in_progress" || !p.questions) {
        router.replace({ pathname: "/(app)/result/[id]", params: { id: sessionId } });
        return;
      }
      const q = new AnswerQueue({ sessionId, store: kv, send: (a) => api.sessions.saveAnswers(sessionId, a) });
      await q.load();
      q.seedFromServer(p.answers ?? []);
      queue.current = q;

      // what the server has, then anything newer that is still waiting on this phone
      const local: Record<string, Local> = {};
      for (const a of p.answers ?? []) local[a.questionId] = { position: a.selectedPosition, flagged: a.flagged };
      for (const a of q.pendingAnswers()) local[a.questionId] = { position: a.selectedPosition, flagged: !!a.flagged };
      setAnswers(local);
      setPaper(p);
      setPaused(p.session.paused);
      setClock(p.session.remainingSeconds);
      setSaveState(q.pendingCount > 0 ? "waiting" : "saved");
      if (p.session.kind !== "drill") q.start(15_000);
      // a drill resumes at the first question without an answer
      if (p.session.kind === "drill") {
        const firstOpen = (p.questions ?? []).findIndex((x) => !local[x.id] || local[x.id]!.position === null);
        setIndex(firstOpen === -1 ? 0 : firstOpen);
      }
      void q.flush().then((o) => setSaveState(o.status === "offline" ? "waiting" : "saved"));
    } catch (e) {
      setLoadError(messageOf(e));
    }
  }, [sessionId, router, setClock]);

  useEffect(() => {
    void load();
    return () => queue.current?.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // flush when the app goes to the background; re-sync the clock when it returns
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state !== "active") void queue.current?.flush();
      else if (paper && !submitting.current) void resync();
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper]);

  const resync = async () => {
    try {
      const p = await api.sessions.get(sessionId);
      if (p.session.status !== "in_progress") {
        router.replace({ pathname: "/(app)/result/[id]", params: { id: sessionId } });
        return;
      }
      if (!p.session.paused) setClock(p.session.remainingSeconds);
    } catch {
      /* offline: keep going on the phone's own countdown */
    }
  };

  // ---------------------------------------------------------------- the clock

  useEffect(() => {
    if (isDrill || deadline.current === null || paused) return;
    const id = setInterval(() => {
      const left = Math.max(0, Math.ceil(((deadline.current ?? 0) - Date.now()) / 1000));
      setSecondsLeft(left);
      if (left === 0 && !submitting.current) void finish(true);
    }, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paper, paused, isDrill]);

  // ---------------------------------------------------------------- answering

  const bankTime = () => {
    if (!current) return 0;
    const now = Date.now();
    spent.current[current.id] = (spent.current[current.id] ?? 0) + (now - shownAt.current);
    shownAt.current = now;
    return spent.current[current.id]!;
  };

  const go = (to: number) => {
    bankTime();
    setIndex(Math.max(0, Math.min(questions.length - 1, to)));
    shownAt.current = Date.now();
    setPanel(false);
    void queue.current?.flush().then((o) => setSaveState(o.status === "offline" ? "waiting" : "saved"));
  };

  const choose = async (position: number) => {
    if (!current || !queue.current) return;
    const existing = answers[current.id];
    if (isDrill && feedback[current.id]) return; // first attempt is final in practice
    const same = existing?.position === position;
    const next = isDrill ? position : same ? null : position; // mocks: tap again to clear
    const flagged = existing?.flagged ?? false;
    setAnswers((a) => ({ ...a, [current.id]: { position: next, flagged } }));
    await queue.current.record({ questionId: current.id, selectedPosition: next, timeSpentMs: bankTime(), flagged });
    setSaveState("waiting");
    if (isDrill && next !== null) {
      const out = await queue.current.flush();
      if (out.status === "sent") {
        setSaveState("saved");
        const f = out.response.feedback.find((x) => x.questionId === current.id);
        if (f) setFeedback((m) => ({ ...m, [current.id]: f }));
      } else if (out.status === "offline") {
        setNotice("No signal. Your answer is saved on this phone and will be marked when you are back online.");
      } else if (out.status === "rejected") {
        setNotice(out.error.message);
      } else if (out.status === "closed") {
        router.replace({ pathname: "/(app)/result/[id]", params: { id: sessionId } });
      }
    }
  };

  const toggleFlag = async () => {
    if (!current || !queue.current || isDrill) return;
    const existing = answers[current.id] ?? { position: null, flagged: false };
    const flagged = !existing.flagged;
    setAnswers((a) => ({ ...a, [current.id]: { ...existing, flagged } }));
    await queue.current.record({ questionId: current.id, selectedPosition: existing.position, timeSpentMs: bankTime(), flagged });
    setSaveState("waiting");
  };

  // ---------------------------------------------------------------- pause, submit, leave

  const pause = async () => {
    setBusy(true);
    try {
      await queue.current?.flush();
      const r = await api.sessions.pause(sessionId);
      setPaused(true);
      setSecondsLeft(r.remainingSeconds ?? secondsLeft);
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    setBusy(true);
    try {
      const r = await api.sessions.resume(sessionId);
      setClock(r.remainingSeconds ?? secondsLeft);
      shownAt.current = Date.now();
      setPaused(false);
    } catch (e) {
      setNotice(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = async (auto = false) => {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setConfirm(false);
    bankTime();
    try {
      queue.current?.stop();
      const result = await api.sessions.submit(sessionId, queue.current?.pendingAnswers());
      rememberNewBadges(sessionId, result.newBadges);
      await queue.current?.clear();
      router.replace({ pathname: "/(app)/result/[id]", params: { id: sessionId } });
    } catch (e) {
      submitting.current = false;
      setBusy(false);
      if (e instanceof ApiError && e.isNetwork) {
        setNotice("No signal. Your answers are safe on this phone. Reconnect and press Submit again." + (auto ? " Time is counted by our server, so you will not lose marks." : ""));
        if (!isDrill) queue.current?.start(15_000);
      } else {
        setNotice(messageOf(e));
      }
    }
  };

  const abandon = async () => {
    setLeave(false);
    try {
      await api.sessions.abandon(sessionId);
    } catch {
      /* it will be closed automatically after a day */
    }
    await queue.current?.clear();
    router.replace("/(app)/(tabs)");
  };

  // ---------------------------------------------------------------- derived

  const subjects = useMemo(() => [...new Set(questions.map((q) => q.subject))], [questions]);
  const answeredCount = questions.filter((q) => answers[q.id]?.position != null).length;
  const flaggedCount = questions.filter((q) => answers[q.id]?.flagged).length;
  const showCalc = !!current && CALCULATOR_SUBJECTS.has(current.subject);
  const fb = current ? feedback[current.id] : undefined;
  const lowTime = secondsLeft !== null && secondsLeft <= 300;

  if (loadError) {
    return (
      <View style={{ flex: 1, padding: spacing.lg, backgroundColor: theme.background, gap: 12, justifyContent: "center" }}>
        <T variant="title">We could not open this test</T>
        <T tone="secondary">{loadError}</T>
        <Button label="Try again" onPress={() => void load()} />
        <Button label="Back to home" kind="ghost" onPress={() => router.replace("/(app)/(tabs)")} />
      </View>
    );
  }
  if (!paper || !current) return <Loading label="Opening your test..." />;

  const mine = answers[current.id];

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      {/* top bar */}
      <View style={{ backgroundColor: theme.primary, paddingTop: insets.top + 8, paddingBottom: 10, paddingHorizontal: spacing.lg, gap: 6 }}>
        <Row style={{ justifyContent: "space-between" }}>
          <T bold tone="onPrimary">
            {kind === "diagnostic" ? "Diagnostic" : kind === "full_mock" ? "Full mock" : "Practice"}
            {paper.session.supervised ? " · Supervised" : ""}
          </T>
          {secondsLeft !== null ? (
            <View accessible accessibilityRole="timer" accessibilityLabel={`${Math.floor(secondsLeft / 60)} minutes left`} style={{ backgroundColor: lowTime ? theme.error : theme.surface, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 }}>
              <T bold style={{ color: lowTime ? theme.onError : theme.textPrimary }}>
                {lowTime ? "⏱ " : ""}
                {clock(secondsLeft)}
              </T>
            </View>
          ) : null}
        </Row>
        <Row style={{ justifyContent: "space-between" }}>
          <T variant="small" tone="onPrimary">
            Question {index + 1} of {questions.length} · {answeredCount} answered
          </T>
          <T variant="small" tone="onPrimary">
            {saveState === "saved" ? "✓ Saved" : "⟳ Saving..."}
          </T>
        </Row>
      </View>

      {/* subject tabs */}
      {subjects.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: theme.divider }} contentContainerStyle={{ padding: 8, gap: 8 }}>
          {subjects.map((s) => {
            const active = current.subject === s;
            return (
              <Pressable
                key={s}
                accessibilityRole="tab"
                accessibilityState={{ selected: active }}
                onPress={() => go(questions.findIndex((q) => q.subject === s))}
                style={{ minHeight: MIN_TOUCH_TARGET_DP - 8, paddingHorizontal: 14, justifyContent: "center", borderRadius: 8, backgroundColor: active ? theme.primary : theme.surface, borderWidth: 1, borderColor: active ? theme.primary : theme.border }}
              >
                <T bold tone={active ? "onPrimary" : "primary"}>
                  {s.replace(/_/g, " ")}
                </T>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : null}

      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg, maxWidth: 760, width: "100%", alignSelf: "center" }}>
        {notice ? <Banner text={notice} action={<Button label="OK" kind="ghost" small onPress={() => setNotice(null)} />} /> : null}

        <Row style={{ justifyContent: "space-between" }}>
          <T variant="small" tone="secondary">
            {current.subject.replace(/_/g, " ").toUpperCase()}
          </T>
          {mine?.flagged ? <AnswerBadge state="flagged" /> : null}
        </Row>

        <MathText text={current.stem} variant="bodyLarge" />

        <View style={{ gap: 10 }} accessibilityRole="radiogroup">
          {current.options.map((opt, i) => {
            const selected = mine?.position === i;
            const revealed = !!fb;
            const isCorrect = revealed && fb!.correctPosition === i;
            const isWrongPick = revealed && selected && !fb!.correct;
            const fill = isCorrect ? theme.success : isWrongPick ? theme.error : selected ? theme.primary : theme.background;
            const on = isCorrect ? theme.onSuccess : isWrongPick ? theme.onError : selected ? theme.onPrimary : theme.textPrimary;
            return (
              <Pressable
                key={i}
                accessibilityRole="radio"
                accessibilityState={{ selected, disabled: revealed }}
                accessibilityLabel={`Option ${LETTERS[i]}`}
                disabled={revealed || busy}
                onPress={() => void choose(i)}
                style={{ minHeight: MIN_TOUCH_TARGET_DP + 8, flexDirection: "row", alignItems: "center", gap: 12, padding: 12, borderRadius: 12, borderWidth: 2, borderColor: selected || isCorrect ? fill : theme.border, backgroundColor: fill }}
              >
                <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center", borderWidth: 2, borderColor: on }}>
                  <T bold style={{ color: on }}>
                    {isCorrect ? "✓" : isWrongPick ? "✗" : LETTERS[i]}
                  </T>
                </View>
                <View style={{ flex: 1 }}>
                  <MathText text={opt} style={{ color: on }} tone={selected || isCorrect || isWrongPick ? "onPrimary" : "primary"} />
                </View>
              </Pressable>
            );
          })}
        </View>

        {fb ? (
          <Card>
            <AnswerBadge state={fb.correct ? "correct" : "wrong"} />
            {fb.xp > 0 ? <T bold>+{fb.xp} XP</T> : null}
            {fb.explanation.short ? <MathText text={fb.explanation.short} /> : null}
            {fb.explanation.wrongOption ? <MathText text={`Why your answer was not right: ${fb.explanation.wrongOption}`} tone="secondary" /> : null}
            {fb.explanation.workedSolution ? <MathText text={fb.explanation.workedSolution} /> : null}
            {fb.explanation.fullAvailableOnUpgrade ? (
              <Button label="See the full worked solution" kind="secondary" small onPress={() => router.push("/(app)/plans")} />
            ) : null}
            <ReportQuestion questionId={current.id} />
          </Card>
        ) : null}
      </ScrollView>

      {/* bottom controls */}
      <View style={{ padding: spacing.md, paddingBottom: insets.bottom + spacing.md, gap: 8, borderTopWidth: 1, borderTopColor: theme.divider, backgroundColor: theme.background }}>
        <Row wrap style={{ justifyContent: "space-between" }}>
          <Button label="Previous" kind="secondary" small onPress={() => go(index - 1)} disabled={index === 0} />
          {!isDrill ? <Button label={mine?.flagged ? "Unflag" : "Flag"} kind="secondary" small onPress={() => void toggleFlag()} /> : null}
          {showCalc ? <Button label="Calculator" kind="secondary" small onPress={() => setCalc(true)} /> : null}
          <Button label="Panel" kind="secondary" small onPress={() => setPanel(true)} />
          {index < questions.length - 1 ? (
            <Button label="Next" small onPress={() => go(index + 1)} />
          ) : (
            <Button label="Finish" kind="energy" small onPress={() => (isDrill ? void finish() : setConfirm(true))} busy={busy} />
          )}
        </Row>
        <Row wrap style={{ justifyContent: "space-between" }}>
          <Button label="Leave" kind="ghost" small onPress={() => setLeave(true)} />
          {!isDrill ? <Button label="Pause" kind="ghost" small onPress={() => void pause()} busy={busy} /> : null}
          {!isDrill ? <Button label="Submit test" kind="energy" small onPress={() => setConfirm(true)} /> : null}
        </Row>
      </View>

      <Calculator visible={calc} onClose={() => setCalc(false)} />

      {/* question panel */}
      <Modal visible={panel} animationType="slide" onRequestClose={() => setPanel(false)}>
        <View style={{ flex: 1, backgroundColor: theme.background, paddingTop: insets.top + 12 }}>
          <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
            <T variant="title">Questions</T>
            <T tone="secondary">✓ answered · ⚑ flagged · – not answered</T>
            <Row wrap gap={8}>
              {questions.map((q, i) => {
                const a = answers[q.id];
                const done = a?.position != null;
                const sym = a?.flagged ? "⚑" : done ? "✓" : "–";
                return (
                  <Pressable
                    key={q.id}
                    accessibilityRole="button"
                    accessibilityLabel={`Question ${i + 1}, ${a?.flagged ? "flagged" : done ? "answered" : "not answered"}`}
                    onPress={() => go(i)}
                    style={{ width: 56, minHeight: MIN_TOUCH_TARGET_DP + 8, borderRadius: 10, alignItems: "center", justifyContent: "center", borderWidth: i === index ? 3 : 1, borderColor: i === index ? theme.primary : theme.border, backgroundColor: done ? theme.surface : theme.background }}
                  >
                    <T bold>{i + 1}</T>
                    <T variant="small" tone={a?.flagged ? "link" : done ? "success" : "secondary"}>
                      {sym}
                    </T>
                  </Pressable>
                );
              })}
            </Row>
          </ScrollView>
          <View style={{ padding: spacing.lg, paddingBottom: insets.bottom + spacing.lg }}>
            <Button label="Back to the question" onPress={() => setPanel(false)} />
          </View>
        </View>
      </Modal>

      {/* submit confirmation */}
      <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => setConfirm(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", padding: spacing.lg }}>
          <View accessibilityViewIsModal style={{ backgroundColor: theme.background, borderRadius: 16, padding: spacing.lg, gap: spacing.md, maxWidth: 420, width: "100%", alignSelf: "center" }}>
            <T variant="title">Submit your test?</T>
            <T>
              You answered {answeredCount} of {questions.length} questions.
            </T>
            {questions.length - answeredCount > 0 ? <T tone="error">{questions.length - answeredCount} not answered. Unanswered questions score zero.</T> : null}
            {flaggedCount > 0 ? <T tone="secondary">{flaggedCount} flagged for review.</T> : null}
            <Button label="Yes, submit" kind="energy" onPress={() => void finish()} busy={busy} />
            <Button label="Keep working" kind="secondary" onPress={() => setConfirm(false)} />
          </View>
        </View>
      </Modal>

      {/* leave */}
      <Modal visible={leave} transparent animationType="fade" onRequestClose={() => setLeave(false)}>
        <View style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.5)", justifyContent: "center", padding: spacing.lg }}>
          <View accessibilityViewIsModal style={{ backgroundColor: theme.background, borderRadius: 16, padding: spacing.lg, gap: spacing.md, maxWidth: 420, width: "100%", alignSelf: "center" }}>
            <T variant="title">Leave this test?</T>
            {isDrill ? (
              <T>Your answers so far are kept. You can start a new practice any time.</T>
            ) : (
              <T>The clock keeps running while you are away. You can come back and continue until the time is up, and your answers are saved.</T>
            )}
            <Button label="Leave the test" kind="secondary" onPress={() => void (isDrill ? abandon() : (setLeave(false), router.replace("/(app)/(tabs)")))} />
            <Button label="Keep going" onPress={() => setLeave(false)} />
          </View>
        </View>
      </Modal>

      {/* paused */}
      <Modal visible={paused} animationType="fade" onRequestClose={() => undefined}>
        <View style={{ flex: 1, backgroundColor: theme.background, padding: spacing.lg, justifyContent: "center", gap: spacing.md }}>
          <T variant="headline">Test paused</T>
          <T>The clock is stopped and the questions are hidden.</T>
          <Banner text="A mock that has been paused does not count towards your predicted score, so the prediction stays fair." />
          <Button label="Resume the test" onPress={() => void resume()} busy={busy} />
        </View>
      </Modal>
    </View>
  );
}
