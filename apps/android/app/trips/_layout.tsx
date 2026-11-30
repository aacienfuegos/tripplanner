import { Stack } from "expo-router";
import { useColorScheme } from "nativewind";
import { useT } from "@/contexts/I18nContext";
import ModuleSwitcherHeader from "@/components/ModuleSwitcherHeader";
import SettingsHeaderButton from "@/components/SettingsHeaderButton";

export default function TripsLayout() {
  const { t } = useT();
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";
  const headerBg = isDark ? "#18181b" : "#ffffff";
  const headerTint = isDark ? "#f1f5f9" : "#374151";

  return (
    <Stack
      screenOptions={{
        headerStyle: { backgroundColor: headerBg },
        headerTintColor: headerTint,
        headerTitleStyle: { fontWeight: "700" },
      }}
    >
      <Stack.Screen
        name="index"
        options={{
          headerShown: true,
          headerTitle: () => <ModuleSwitcherHeader current="trips" />,
          headerRight: () => <SettingsHeaderButton />,
        }}
      />
      <Stack.Screen
        name="new"
        options={{
          title: t.newTrip,
          presentation: "modal",
          headerStyle: { backgroundColor: headerBg },
          headerTintColor: headerTint,
        }}
      />
      <Stack.Screen name="[id]" options={{ headerShown: false }} />
    </Stack>
  );
}
