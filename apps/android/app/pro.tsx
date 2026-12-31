import { useEffect, useState } from "react";
import { View, Text, ScrollView, TouchableOpacity, ActivityIndicator } from "react-native";
import { Redirect, Stack } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useColorScheme } from "nativewind";
import Constants from "expo-constants";
import { PRO_ALWAYS_ON, usePro } from "@/contexts/ProContext";
import { useT } from "@/contexts/I18nContext";
import { PRO_FEATURES, ProFeature } from "@/lib/pro-limits";
import type { ProOption } from "@/lib/pro-products";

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

        <View className="mt-4">
          <PurchaseSection />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function PurchaseSection() {
  const { t } = useT();
  const { isPro, pending, kind, products, purchasing, loadProducts, purchase, restore, manageSubscription } = usePro();
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    if (!isPro && !pending) void loadProducts();
  }, [isPro, pending, loadProducts]);

  if (isPro) {
    return (
      <View className="bg-white dark:bg-zinc-900 rounded-2xl p-4 shadow-sm">
        <View className="flex-row items-center gap-3">
          <Ionicons name="checkmark-circle" size={22} color="#0891b2" />
          <Text className="flex-1 font-bold text-slate-900 dark:text-white">{t.proActiveTitle}</Text>
        </View>
        {kind === "subscription" && (
          <TouchableOpacity onPress={() => void manageSubscription()} className="mt-4 rounded-2xl py-3 items-center border border-cyan-600">
            <Text className="font-semibold text-cyan-700 dark:text-cyan-400">{t.manageSubscription}</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }

  const optionText: Record<ProOption, { title: string; period: string }> = {
    monthly: { title: t.proMonthly, period: t.perMonth },
    yearly: { title: t.proYearly, period: t.perYear },
    lifetime: { title: t.proLifetime, period: t.oneTimePurchase },
  };

  async function onRestore() {
    setRestoring(true);
    await restore();
    setRestoring(false);
  }

  return (
    <View className="gap-3">
      {pending ? (
        <View className="bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-900 rounded-2xl p-4 flex-row items-start gap-3">
          <Ionicons name="time-outline" size={20} color="#d97706" />
          <Text className="flex-1 text-sm text-amber-800 dark:text-amber-300">{t.purchasePending}</Text>
        </View>
      ) : products.status === "ready" ? (
        products.products.map((p) => (
          <TouchableOpacity
            key={p.option}
            disabled={purchasing}
            onPress={() => void purchase(p.option)}
            className={`bg-white dark:bg-zinc-900 rounded-2xl p-4 shadow-sm flex-row items-center gap-3 ${purchasing ? "opacity-50" : ""}`}
          >
            <View className="flex-1">
              <Text className="font-bold text-slate-900 dark:text-white">{optionText[p.option].title}</Text>
              <Text className="text-sm text-slate-500 dark:text-slate-400">{optionText[p.option].period}</Text>
            </View>
            <Text className="text-base font-bold text-cyan-700 dark:text-cyan-400">{p.displayPrice}</Text>
          </TouchableOpacity>
        ))
      ) : products.status === "error" ? (
        <View className="bg-white dark:bg-zinc-900 rounded-2xl p-4 shadow-sm">
          <Text className="text-sm text-slate-600 dark:text-slate-300">{t.pricesUnavailable}</Text>
          <TouchableOpacity onPress={() => void loadProducts()} className="mt-3 rounded-2xl py-3 items-center border border-cyan-600">
            <Text className="font-semibold text-cyan-700 dark:text-cyan-400">{t.retry}</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View className="py-6 items-center">
          <ActivityIndicator color="#0891b2" />
        </View>
      )}

      {purchasing && <ActivityIndicator color="#0891b2" />}

      <TouchableOpacity disabled={restoring} onPress={() => void onRestore()} className="py-3 items-center">
        {restoring ? (
          <ActivityIndicator color="#0891b2" />
        ) : (
          <Text className="text-sm font-semibold text-cyan-700 dark:text-cyan-400">{t.restorePurchases}</Text>
        )}
      </TouchableOpacity>
    </View>
  );
}
