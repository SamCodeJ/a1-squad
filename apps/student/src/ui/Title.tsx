import { Stack } from "expo-router";

/** Sets the header title of the screen it is placed in. */
export function Title({ text }: { text: string }) {
  return <Stack.Screen options={{ title: text }} />;
}
