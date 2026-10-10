import { useRouter } from "expo-router";
import { useMemo, useState } from "react";
import { ExamCode, ExamInfo } from "@a1/client";
import { api } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { useExams } from "../../lib/exams";
import { useAction, useAsync } from "../../lib/hooks";
import { Banner, Button, Chip, Field, Load, Row, Screen, Section, T } from "../../ui";

type ClassLevel = "SS1" | "SS2" | "SS3" | "graduate";
const LEVELS: { value: ClassLevel; label: string }[] = [
  { value: "SS1", label: "SS1" },
  { value: "SS2", label: "SS2" },
  { value: "SS3", label: "SS3" },
  { value: "graduate", label: "Finished school" },
];
const MINUTES = [15, 30, 45, 60, 90];

export default function Onboarding() {
  const router = useRouter();
  const { refresh } = useAuth();
  const { reload } = useExams();
  const exams = useAsync(() => api.onboarding.exams(), []);

  const [exam, setExam] = useState<ExamCode | null>(null);
  const [subjects, setSubjects] = useState<string[]>([]);
  const [level, setLevel] = useState<ClassLevel | null>(null);
  const [minutes, setMinutes] = useState<number>(30);
  const [school, setSchool] = useState("");
  const [target, setTarget] = useState("");

  const info: ExamInfo | undefined = useMemo(() => exams.data?.find((e) => e.exam === exam), [exams.data, exam]);

  const pick = (e: ExamInfo) => {
    setExam(e.exam);
    // required subjects (English for UTME) are chosen for them
    setSubjects([...e.requiredSubjects]);
  };
  const toggle = (code: string) => {
    if (!info) return;
    if (info.requiredSubjects.includes(code)) return;
    setSubjects((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));
  };

  // the same rules the server enforces (it has the final say), so mistakes show up before pressing "Finish"
  const problems = useMemo(() => {
    if (!info) return ["Choose your exam."];
    const out: string[] = [];
    for (const r of info.requiredSubjects) if (!subjects.includes(r)) out.push(`${r} is compulsory.`);
    const { min, max } = info.subjectsPerSitting;
    if (subjects.length < min || subjects.length > max) out.push(min === max ? `Choose exactly ${min} subjects.` : `Choose between ${min} and ${max} subjects.`);
    return out;
  }, [info, subjects]);

  const save = useAction(async () => {
    if (!exam) return;
    await api.onboarding.saveExams({ exams: [{ exam, subjects, primary: true }] });
    const targetScore = target.trim() ? Number(target.trim()) : undefined;
    await api.onboarding.saveProfile({
      classLevel: level ?? undefined,
      dailyMinutes: minutes,
      schoolNameFreeText: school.trim() || undefined,
      targetScore: targetScore !== undefined && Number.isFinite(targetScore) ? targetScore : undefined,
    });
    await Promise.all([refresh(), reload()]);
    router.replace("/(app)/(tabs)");
  });

  return (
    <Screen>
      <T variant="headline">Let's set up your practice</T>
      <T tone="secondary">This takes a minute. You can change everything later.</T>

      <Section title="Which exam are you preparing for?">
        <Load state={exams}>
          {(list) => (
            <Row wrap>
              {list.map((e) => (
                <Chip key={e.exam} label={`${e.name}`} selected={exam === e.exam} onPress={() => pick(e)} />
              ))}
            </Row>
          )}
        </Load>
      </Section>

      {info ? (
        <Section title="Your subjects">
          <T tone="secondary">
            Choose {info.subjectsPerSitting.min === info.subjectsPerSitting.max ? info.subjectsPerSitting.min : `${info.subjectsPerSitting.min} to ${info.subjectsPerSitting.max}`} subjects. {info.requiredSubjects.length ? `${info.requiredSubjects.join(", ")} ${info.requiredSubjects.length > 1 ? "are" : "is"} compulsory.` : ""}
          </T>
          <Row wrap>
            {info.subjects.map((s) => (
              <Chip key={s.code} label={s.name} selected={subjects.includes(s.code)} onPress={() => toggle(s.code)} />
            ))}
          </Row>
          {subjects.length > 0 && problems.length > 0 ? <Banner text={problems.join(" ")} /> : null}
        </Section>
      ) : null}

      <Section title="Your class">
        <Row wrap>
          {LEVELS.map((l) => (
            <Chip key={l.value} label={l.label} selected={level === l.value} onPress={() => setLevel(l.value)} />
          ))}
        </Row>
      </Section>

      <Section title="How long can you practise each day?">
        <Row wrap>
          {MINUTES.map((m) => (
            <Chip key={m} label={`${m} min`} selected={minutes === m} onPress={() => setMinutes(m)} />
          ))}
        </Row>
      </Section>

      <Field label="Your school (optional)" value={school} onChangeText={setSchool} help="Type the name of your school. Only you and your teachers can see it." />
      {exam === "UTME" ? <Field label="Target score (optional)" keyboardType="number-pad" value={target} onChangeText={setTarget} help="Out of 400. You can choose a university and course later." /> : null}

      {save.error ? <T tone="error">{save.error}</T> : null}
      <Button label="Finish" onPress={() => void save.run()} busy={save.busy} disabled={!exam || problems.length > 0 || !level} />
    </Screen>
  );
}
