import { View, Text, ScrollView } from "react-native";
import { Redirect, Stack } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useColorScheme } from "nativewind";
import Constants from "expo-constants";
import { PRO_ALWAYS_ON } from "@/contexts/ProContext";
import { useT } from "@/contexts/I18nContext";
import { PRO_FEATURES, ProFeature } from "@/lib/pro-limits";

type IoniconName = keyof typeof Ionicons.glyphMap;

const FEATURE_ICONS: Record<ProFeature, IoniconName> = {
  trips: "airplane-outline",
  equipment: "briefcase-outline",
  stats: "stats-chart-outline",
  importers: "download-outline",
};

export default function ProScreen() {
  const { t } = useT();
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";

  if (PRO_ALWAYS_ON) return <Redirect href="/" />;

  const featureLabels: Record<ProFeature, string> = {
    trips: t.proBenefitTrips,
    equipment: t.proBenefitEquipment,
    stats: t.proBenefitStats,
    importers: t.proBenefitImporters,
  };
  const planName = t.proPlan(Constants.expoConfig?.name ?? "Sub");

  return (
    <SafeAreaView className="flex-1 bg-zinc-50 dark:bg-zinc-950" edges={["bottom"]}>
      <Stack.Screen options={{ title: planName, headerShown: true,
        headerStyle: { backgroundColor: isDark ? "#18181b" : "#ffffff" },
        headerTintColor: isDark ? "#f1f5f9" : "#374151",
        headerTitleStyle: { fontWeight: "700" },
      }} />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
        <View className="bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm">
          <View className="px-4 py-3 border-b border-slate-50 dark:border-zinc-800">
            <Text className="text-xs font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">{t.proBenefitsTitle}</Text>
          </View>
          <View className="px-4 py-4 gap-4">
            {PRO_FEATURES.map((feature) => (
              <View key={feature} className="flex-row items-center gap-3">
                <View className="w-10 h-10 bg-cyan-50 dark:bg-cyan-950 rounded-2xl items-center justify-center">
                  <Ionicons name={FEATURE_ICONS[feature]} size={20} color="#0891b2" />
                </View>
                <Text className="flex-1 text-sm font-medium text-slate-800 dark:text-slate-200">{featureLabels[feature]}</Text>
              </View>
            ))}
          </View>
        </View>

        <View className="mt-4 bg-white dark:bg-zinc-900 rounded-2xl p-4 shadow-sm flex-row items-start gap-3">
          <Ionicons name="time-outline" size={20} color={isDark ? "#a1a1aa" : "#64748b"} />
          <View className="flex-1">
            <Text className="font-bold text-slate-900 dark:text-white">{t.comingSoon}</Text>
            <Text className="mt-1 text-sm text-slate-500 dark:text-slate-400">{t.upgradeComingSoonMsg}</Text>
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}
