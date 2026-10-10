import { useState } from "react";
import { View } from "react-native";
import { Doc } from "@a1/client";
import { useAsync } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import { Chip } from "./Field";
import { Card, Empty, Load, Row } from "./layout";
import { T } from "./Text";

const MEASURES: { code: string; label: string }[] = [
  { code: "improved", label: "Most improved" },
  { code: "consistency", label: "Most consistent" },
  { code: "correct", label: "Most correct" },
];
const PERIODS: { code: string; label: string }[] = [
  { code: "week", label: "This week" },
  { code: "month", label: "This month" },
  { code: "season", label: "This season" },
];
const UNIT: Record<string, string> = { percent_points: "points better", active_days: "days practised", questions: "correct" };

/** A leaderboard: nicknames and numbers only. The student's own row says "You" in words, not just colour. */
export function Board({ load, measures, deps }: { load: (measure: string, period: string) => Promise<Doc>; measures?: string[]; deps?: unknown[] }) {
  const { theme } = useTheme();
  const shown = measures?.length ? MEASURES.filter((m) => measures.includes(m.code)) : MEASURES;
  const [measure, setMeasure] = useState(shown[0]!.code);
  const [period, setPeriod] = useState("week");
  const state = useAsync(() => load(measure, period), [measure, period, ...(deps ?? [])]);

  return (
    <View style={{ gap: 12 }}>
      {shown.length > 1 ? (
        <Row wrap>
          {shown.map((m) => (
            <Chip key={m.code} label={m.label} selected={measure === m.code} onPress={() => setMeasure(m.code)} />
          ))}
        </Row>
      ) : null}
      <Row wrap>
        {PERIODS.map((p) => (
          <Chip key={p.code} label={p.label} selected={period === p.code} onPress={() => setPeriod(p.code)} />
        ))}
      </Row>
      <Load state={state}>
        {(b) =>
          b.entries.length === 0 ? (
            <Empty title="No one on this board yet" body="Finish a practice or two and you will show up here." />
          ) : (
            <Card>
              {b.entries.map((e: { rank: number; nickname: string; value: number; you: boolean }) => (
                <Row key={`${e.rank}-${e.nickname}`} style={{ justifyContent: "space-between", backgroundColor: e.you ? theme.surface : undefined, paddingVertical: 6 }}>
                  <T bold style={{ width: 36 }}>
                    {e.rank}.
                  </T>
                  <T bold={e.you} style={{ flex: 1 }}>
                    {e.nickname}
                    {e.you ? " (You)" : ""}
                  </T>
                  <T bold>
                    {e.value} <T variant="small" tone="secondary">{UNIT[b.unit] ?? ""}</T>
                  </T>
                </Row>
              ))}
              {b.you && !b.entries.some((e: { you: boolean }) => e.you) ? <T tone="secondary">You are number {b.you.rank} on this board.</T> : null}
              {b.ranked ? <T variant="small" tone="secondary">{b.ranked} students ranked</T> : null}
            </Card>
          )
        }
      </Load>
    </View>
  );
}
