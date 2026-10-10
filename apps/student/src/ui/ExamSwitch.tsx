import { EXAM_LABEL, useExams } from "../lib/exams";
import { Chip } from "./Field";
import { Row } from "./layout";

/** Shown only when the student is preparing for more than one exam. */
export function ExamSwitch() {
  const { exams, current, setCurrent } = useExams();
  if (exams.length < 2) return null;
  return (
    <Row wrap>
      {exams.map((e) => (
        <Chip key={e.exam} label={EXAM_LABEL[e.exam]} selected={current?.exam === e.exam} onPress={() => setCurrent(e.exam)} />
      ))}
    </Row>
  );
}
