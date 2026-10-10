import { Tabs } from "expo-router";
import { ColorValue, Text } from "react-native";
import { useTheme } from "../../../lib/theme";

const icon = (glyph: string) =>
  function TabIcon({ color }: { color: ColorValue }) {
    return <Text style={{ color, fontSize: 20 }}>{glyph}</Text>;
  };

export default function TabsLayout() {
  const { theme } = useTheme();
  return (
    <Tabs
      screenOptions={{
        headerStyle: { backgroundColor: theme.primary },
        headerTintColor: theme.onPrimary,
        headerTitleStyle: { fontWeight: "700" },
        tabBarActiveTintColor: theme.link,
        tabBarInactiveTintColor: theme.textSecondary,
        tabBarStyle: { backgroundColor: theme.background, borderTopColor: theme.divider, minHeight: 60 },
        tabBarLabelStyle: { fontSize: 13, fontWeight: "600" },
        sceneStyle: { backgroundColor: theme.background },
      }}
    >
      <Tabs.Screen name="index" options={{ title: "Home", tabBarIcon: icon("⌂") }} />
      <Tabs.Screen name="practice" options={{ title: "Practice", tabBarIcon: icon("✎") }} />
      <Tabs.Screen name="progress" options={{ title: "Progress", tabBarIcon: icon("▲") }} />
      <Tabs.Screen name="groups" options={{ title: "Squad", tabBarIcon: icon("☺") }} />
      <Tabs.Screen name="me" options={{ title: "Me", tabBarIcon: icon("●") }} />
    </Tabs>
  );
}
