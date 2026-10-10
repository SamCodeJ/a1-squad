import { useLocalSearchParams } from "expo-router";
import { Player } from "../../../test/Player";

export default function TestScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <Player sessionId={String(id)} />;
}
