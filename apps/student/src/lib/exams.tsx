import { ReactNode, createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { ExamCode, MyExam } from "@a1/client";
import { api } from "./api";
import { readJson, writeJson } from "./storage";

interface ExamContextValue {
  loaded: boolean;
  exams: MyExam[];
  /** The exam the app is showing right now. */
  current: MyExam | null;
  setCurrent(exam: ExamCode): void;
  reload(): Promise<void>;
}

const Ctx = createContext<ExamContextValue | null>(null);
const KEY = "a1.currentExam";
export const EXAM_LABEL: Record<ExamCode, string> = { UTME: "UTME", WASSCE: "WASSCE", NECO: "NECO", POST_UTME: "Post-UTME" };

export function ExamProvider({ children }: { children: ReactNode }) {
  const [loaded, setLoaded] = useState(false);
  const [exams, setExams] = useState<MyExam[]>([]);
  const [chosen, setChosen] = useState<ExamCode | null>(null);

  const reload = useCallback(async () => {
    try {
      setExams(await api.onboarding.myExams());
    } catch {
      /* keep what we had: offline */
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void readJson<ExamCode>(KEY).then((c) => c && setChosen(c));
    void reload();
  }, [reload]);

  const value = useMemo<ExamContextValue>(() => {
    const current = exams.find((e) => e.exam === chosen) ?? exams.find((e) => e.primary) ?? exams[0] ?? null;
    return {
      loaded,
      exams,
      current,
      setCurrent: (exam) => {
        setChosen(exam);
        void writeJson(KEY, exam);
      },
      reload,
    };
  }, [loaded, exams, chosen, reload]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useExams(): ExamContextValue {
  const v = useContext(Ctx);
  if (!v) throw new Error("useExams must be used inside ExamProvider");
  return v;
}
