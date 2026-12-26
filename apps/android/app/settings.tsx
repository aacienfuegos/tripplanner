import { useState } from "react";
import { View, Text, Switch, TouchableOpacity, ScrollView, Linking, ActivityIndicator, Alert } from "react-native";
import { Stack, useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { useColorScheme } from "nativewind";
import Constants from "expo-constants";
import { PRO_ALWAYS_ON, usePro } from "@/contexts/ProContext";
import { useT } from "@/contexts/I18nContext";
import { useTheme, ThemePreference } from "@/contexts/ThemeContext";
import { useUnits } from "@/contexts/UnitsContext";
import type { Lang } from "@/contexts/I18nContext";
import type { UnitSystem } from "@tripplanner/shared";
import { PRIVACY_POLICY_URLS } from "@/lib/links";
import BackupPasswordModal from "@/components/forms/BackupPasswordModal";
import { createBackup, saveBackupToFolder, shareBackup } from "@/backup/export";
import { pickBackupFile, restoreBackup } from "@/backup/import";
import { BackupError } from "@/backup/format";
import { DEV_TOOLS } from "@/lib/dev-tools";
import { seedDevData } from "@/db/seed";

function OptionSelector<T extends string>({
  options, value, onChange, isDark,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  isDark: boolean;
}) {
  return (
    <View className="flex-row gap-2">
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <TouchableOpacity
            key={opt.value}
            onPress={() => onChange(opt.value)}
            className={`flex-1 py-2 rounded-xl items-center border ${
              active
                ? "bg-blue-600 border-blue-600"
                : isDark
                  ? "bg-zinc-800 border-zinc-700"
                  : "bg-slate-50 border-slate-200"
            }`}
          >
            <Text className={`text-sm font-semibold ${active ? "text-white" : isDark ? "text-slate-300" : "text-slate-600"}`}>
              {opt.label}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

export default function SettingsScreen() {
  const router = useRouter();
  const { isPro, setIsPro, pending, kind, restore, manageSubscription } = usePro();
  const [restoring, setRestoring] = useState(false);
  const [backupMode, setBackupMode] = useState<"export" | "import">("export");
  const [backupVisible, setBackupVisible] = useState(false);
  const [backupBusy, setBackupBusy] = useState(false);
  const [importFile, setImportFile] = useState<Uint8Array | null>(null);
  const { t, lang, setLang } = useT();
  const { preference, setPreference } = useTheme();
  const { unitSystem, setUnitSystem } = useUnits();
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";

  const themeOptions: { value: ThemePreference; label: string }[] = [
    { value: "system", label: t.themeSystem },
    { value: "light",  label: t.themeLight },
    { value: "dark",   label: t.themeDark },
  ];

  const langOptions: { value: Lang; label: string }[] = [
    { value: "es", label: t.langEs },
    { value: "en", label: t.langEn },
  ];

  const unitOptions: { value: UnitSystem; label: string }[] = [
    { value: "METRIC",   label: t.unitMetric },
    { value: "IMPERIAL", label: t.unitImperial },
  ];

  async function onRestore() {
    setRestoring(true);
    await restore();
    setRestoring(false);
  }

  function backupErrorMessage(error: unknown): string {
    const code = error instanceof BackupError ? error.code : "damaged";
    const messages = {
      wrongPassword: t.backupWrongPassword,
      damaged: t.backupDamaged,
      notABackup: t.backupNotABackup,
      tooNew: t.backupTooNew,
    };
    return messages[code];
  }

  async function deliverBackup(deliver: () => Promise<unknown>) {
    try {
      await deliver();
    } catch {
      Alert.alert(t.backupExportFailed);
    }
  }

  async function onExport(password: string) {
    setBackupBusy(true);
    let bytes: Uint8Array;
    try {
      bytes = await createBackup(password, { theme: preference, language: lang, unitSystem });
    } catch {
      setBackupBusy(false);
      setBackupVisible(false);
      Alert.alert(t.backupExportFailed);
      return;
    }
    setBackupBusy(false);
    setBackupVisible(false);
    Alert.alert(t.backupDone, undefined, [
      { text: t.cancel, style: "cancel" },
      { text: t.backupSaveToFolder, onPress: () => void deliverBackup(() => saveBackupToFolder(bytes)) },
      { text: t.backupShare, onPress: () => void deliverBackup(() => shareBackup(bytes)) },
    ]);
  }

  async function onPickImport() {
    try {
      const bytes = await pickBackupFile();
      if (!bytes) return;
      setImportFile(bytes);
      setBackupMode("import");
      setBackupVisible(true);
    } catch (error) {
      Alert.alert(backupErrorMessage(error));
    }
  }

  async function onImport(password: string) {
    if (!importFile) return;
    setBackupBusy(true);
    try {
      const prefs = await restoreBackup(importFile, password);
      setPreference(prefs.theme);
      setLang(prefs.language);
      setUnitSystem(prefs.unitSystem);
      setBackupBusy(false);
      setBackupVisible(false);
      setImportFile(null);
      router.replace("/");
      Alert.alert(t.backupImported);
    } catch (error) {
      setBackupBusy(false);
      // Con la contraseña mal, el modal sigue abierto para volver a escribirla.
      if (!(error instanceof BackupError && error.code === "wrongPassword")) {
        setBackupVisible(false);
        setImportFile(null);
      }
      Alert.alert(backupErrorMessage(error));
    }
  }

  function onLoadSeed() {
    Alert.alert(t.devLoadSeedConfirmTitle, t.devLoadSeedConfirmMsg, [
      { text: t.cancel, style: "cancel" },
      {
        text: t.devLoadSeedConfirmBtn,
        style: "destructive",
        onPress: async () => {
          try {
            await seedDevData();
          } catch {
            // seedDevData borra todo antes de sembrar: si una creación falla,
            // la base queda a medias y Alert ignora la promesa rechazada.
            Alert.alert(t.devLoadSeedError);
          }
          // También tras el error, para que el inicio relea lo que haya quedado.
          router.replace("/");
        },
      },
    ]);
  }

  const commit: unknown = Constants.expoConfig?.extra?.commit;

  return (
    <SafeAreaView className="flex-1 bg-zinc-50 dark:bg-zinc-950">
      <Stack.Screen options={{ title: t.settings, headerShown: true,
        headerStyle: { backgroundColor: isDark ? "#18181b" : "#ffffff" },
        headerTintColor: isDark ? "#f1f5f9" : "#374151",
        headerTitleStyle: { fontWeight: "700" },
      }} />
      <ScrollView className="flex-1">

        {/* Plan */}
        <View className="mx-4 mt-6 bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm">
          <View className="px-4 py-3 border-b border-slate-50 dark:border-zinc-800">
            <Text className="text-xs font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">{t.plan}</Text>
          </View>
          <View className="px-4 py-4">
            {isPro ? (
              <>
                <View className="flex-row items-center gap-3">
                  <View className="w-11 h-11 bg-blue-50 dark:bg-blue-950 rounded-2xl items-center justify-center">
                    <Ionicons name="star" size={22} color="#2563eb" />
                  </View>
                  <View className="flex-1">
                    <Text className="font-bold text-slate-900 dark:text-white">{t.proPlan(Constants.expoConfig?.name ?? "TripPlanner")}</Text>
                    <Text className="text-sm text-slate-500 dark:text-slate-400">{t.proPlanDesc}</Text>
                  </View>
                  <View className="bg-blue-50 dark:bg-blue-950 rounded-full px-3 py-1">
                    <Text className="text-xs font-semibold text-blue-600 dark:text-blue-400">{t.proActive}</Text>
                  </View>
                </View>
                {kind === "subscription" && (
                  <TouchableOpacity
                    onPress={() => void manageSubscription()}
                    className="mt-4 rounded-2xl py-3 items-center border border-blue-600"
                  >
                    <Text className="font-semibold text-blue-600 dark:text-blue-400">{t.manageSubscription}</Text>
                  </TouchableOpacity>
                )}
              </>
            ) : (
              <>
                <View className="flex-row items-center gap-3 mb-4">
                  <View className="w-11 h-11 bg-slate-100 dark:bg-zinc-800 rounded-2xl items-center justify-center">
                    <Ionicons name="person-outline" size={22} color={isDark ? "#71717a" : "#64748b"} />
                  </View>
                  <View className="flex-1">
                    <Text className="font-bold text-slate-900 dark:text-white">{t.freePlan}</Text>
                    <Text className="text-sm text-slate-500 dark:text-slate-400">{t.freePlanDesc}</Text>
                  </View>
                </View>
                {pending && (
                  <View className="mb-4 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-900 rounded-2xl p-3 flex-row items-start gap-2">
                    <Ionicons name="time-outline" size={18} color="#d97706" />
                    <Text className="flex-1 text-sm text-amber-800 dark:text-amber-300">{t.purchasePending}</Text>
                  </View>
                )}
                <TouchableOpacity
                  onPress={() => router.push("/pro")}
                  className="rounded-2xl py-3.5 items-center flex-row justify-center gap-2"
                  style={{ backgroundColor: "#2563eb" }}
                >
                  <Ionicons name="star-outline" size={18} color="white" />
                  <Text className="text-white font-bold text-base">{t.upgradeToProBtn}</Text>
                </TouchableOpacity>
                {!PRO_ALWAYS_ON && (
                  <TouchableOpacity disabled={restoring} onPress={() => void onRestore()} className="pt-3 items-center">
                    {restoring ? (
                      <ActivityIndicator color="#2563eb" />
                    ) : (
                      <Text className="text-sm font-semibold text-blue-600 dark:text-blue-400">{t.restorePurchases}</Text>
                    )}
                  </TouchableOpacity>
                )}
              </>
            )}
          </View>
        </View>

        {/* Appearance */}
        <View className="mx-4 mt-4 bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm">
          <View className="px-4 py-3 border-b border-slate-50 dark:border-zinc-800">
            <Text className="text-xs font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">{t.appearance}</Text>
          </View>
          <View className="px-4 py-4 gap-4">
            <View>
              <Text className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">{t.appearance}</Text>
              <OptionSelector
                options={themeOptions}
                value={preference}
                onChange={setPreference}
                isDark={isDark}
              />
            </View>
            <View>
              <Text className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">{t.language}</Text>
              <OptionSelector
                options={langOptions}
                value={lang}
                onChange={setLang}
                isDark={isDark}
              />
            </View>
            <View>
              <Text className="text-sm font-semibold text-slate-700 dark:text-slate-200 mb-2">{t.unitSystem}</Text>
              <OptionSelector
                options={unitOptions}
                value={unitSystem}
                onChange={setUnitSystem}
                isDark={isDark}
              />
            </View>
          </View>
        </View>

        {/* Backup */}
        <View className="mx-4 mt-4 bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm">
          <View className="px-4 py-3 border-b border-slate-50 dark:border-zinc-800">
            <Text className="text-xs font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">{t.backupTitle}</Text>
          </View>
          <View className="px-4 py-4 gap-3">
            <TouchableOpacity onPress={() => { setBackupMode("export"); setBackupVisible(true); }} className="flex-row items-center justify-between">
              <View className="flex-row items-center gap-3">
                <Ionicons name="cloud-upload-outline" size={20} color="#2563eb" />
                <Text className="text-sm text-slate-700 dark:text-slate-200">{t.backupExport}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color="#94a3b8" />
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => void onPickImport()}
              className="flex-row items-center justify-between pt-3 border-t border-slate-50 dark:border-zinc-800"
            >
              <View className="flex-row items-center gap-3">
                <Ionicons name="cloud-download-outline" size={20} color="#2563eb" />
                <Text className="text-sm text-slate-700 dark:text-slate-200">{t.backupImport}</Text>
              </View>
              <Ionicons name="chevron-forward" size={16} color="#94a3b8" />
            </TouchableOpacity>
          </View>
        </View>

        {/* Herramientas de prueba: con __DEV__ y en las APK de develop (src/lib/dev-tools.ts) */}
        {DEV_TOOLS && (
          <View className="mx-4 mt-4 bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-900 rounded-2xl p-4">
            <View className="flex-row items-center gap-2 mb-3">
              <Ionicons name="code-slash-outline" size={16} color={isDark ? "#fbbf24" : "#92400e"} />
              <Text className="text-xs font-semibold text-amber-800 dark:text-amber-300">{t.devTools}</Text>
            </View>
            {setIsPro && (
              <View className="flex-row items-center justify-between mb-3">
                <Text className="text-sm text-amber-700 dark:text-amber-400">{t.devSimulatePro}</Text>
                <Switch
                  value={isPro}
                  onValueChange={setIsPro}
                  trackColor={{ false: "#d1d5db", true: "#2563eb" }}
                />
              </View>
            )}
            <TouchableOpacity onPress={onLoadSeed} className="flex-row items-center gap-3">
              <Ionicons name="refresh-outline" size={18} color={isDark ? "#fbbf24" : "#92400e"} />
              <Text className="text-sm text-amber-700 dark:text-amber-400">{t.devLoadSeed}</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Information */}
        <View className="mx-4 mt-4 bg-white dark:bg-zinc-900 rounded-2xl overflow-hidden shadow-sm">
          <View className="px-4 py-3 border-b border-slate-50 dark:border-zinc-800">
            <Text className="text-xs font-semibold text-slate-400 dark:text-zinc-500 uppercase tracking-wider">{t.information}</Text>
          </View>
          <View className="px-4 py-4 gap-3">
            <View className="flex-row items-center justify-between">
              <Text className="text-sm text-slate-700 dark:text-slate-200">{t.version}</Text>
              <Text className="text-sm text-slate-400 dark:text-slate-500">
                {Constants.expoConfig?.version}
                {typeof commit === "string" && commit !== "" ? ` (${commit})` : ""}
              </Text>
            </View>
            <TouchableOpacity
              onPress={() => Linking.openURL(PRIVACY_POLICY_URLS[lang])}
              className="flex-row items-center justify-between pt-3 border-t border-slate-50 dark:border-zinc-800"
            >
              <Text className="text-sm text-slate-700 dark:text-slate-200">{t.privacyPolicy}</Text>
              <Ionicons name="open-outline" size={16} color="#94a3b8" />
            </TouchableOpacity>
            <View className="flex-row items-center gap-2 pt-1 border-t border-slate-50 dark:border-zinc-800">
              <Ionicons name="lock-closed-outline" size={14} color="#94a3b8" />
              <Text className="text-xs text-slate-400 dark:text-slate-500 flex-1">{t.localDataNote}</Text>
            </View>
          </View>
        </View>

        <View className="h-8" />
      </ScrollView>
      <BackupPasswordModal
        mode={backupMode}
        visible={backupVisible}
        busy={backupBusy}
        onClose={() => { setBackupVisible(false); setImportFile(null); }}
        onSubmit={(password) => void (backupMode === "import" ? onImport(password) : onExport(password))}
      />
    </SafeAreaView>
  );
}
