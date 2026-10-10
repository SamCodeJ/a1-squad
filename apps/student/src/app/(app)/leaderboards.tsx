import { useState } from "react";
import { api } from "../../lib/api";
import { useExams } from "../../lib/exams";
import { Board, Chip, Loading, Row, Screen, Title } from "../../ui";

export default function Leaderboards() {
  const { current } = useExams();
  const [scope, setScope] = useState<"school" | "national">("school");
  if (!current) return <Loading />;
  const exam = current.exam;
  return (
    <Screen>
      <Title text="Leaderboards" />
      <Row wrap>
        <Chip label="My school" selected={scope === "school"} onPress={() => setScope("school")} />
        <Chip label="Nationwide" selected={scope === "national"} onPress={() => setScope("national")} />
      </Row>
      <Board
        key={scope}
        load={(measure, period) => (scope === "school" ? api.rewards.school({ exam, measure, period }) : api.rewards.national({ exam, measure, period }))}
        deps={[exam, scope]}
      />
    </Screen>
  );
}
