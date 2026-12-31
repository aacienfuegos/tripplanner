import { useState, useEffect } from "react";
import {
  Modal, View, Text, TextInput, TouchableOpacity, ActivityIndicator,
  KeyboardAvoidingView, Platform,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useColorScheme } from "nativewind";
import { useT } from "@/contexts/I18nContext";

const MIN_PASSWORD_LENGTH = 8;

interface Props {
  mode: "export" | "import";
  visible: boolean;
  busy: boolean;
  onClose: () => void;
  onSubmit: (password: string) => void;
}

export default function BackupPasswordModal({ mode, visible, busy, onClose, onSubmit }: Props) {
  const { t } = useT();
  const { colorScheme } = useColorScheme();
  const isDark = colorScheme === "dark";
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (visible) {
      setPassword("");
      setRepeat("");
      setError("");
    }
  }, [visible]);

  function handleSubmit() {
    if (mode === "export") {
      if (password.length < MIN_PASSWORD_LENGTH) return setError(t.backupPasswordTooShort);
      if (password !== repeat) return setError(t.backupPasswordMismatch);
    } else if (!password) {
      return;
    }
    onSubmit(password);
  }

  const inputClass = "border border-gray-300 dark:border-zinc-700 rounded-lg px-3 py-2.5 text-base text-gray-900 dark:text-white dark:bg-zinc-900";

  return (
    <Modal
      visible={visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => !busy && onClose()}
    >
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1 bg-white dark:bg-zinc-950">
        {busy ? (
          <View className="flex-1 items-center justify-center gap-4">
            <ActivityIndicator size="large" color="#2563eb" />
            <Text className="text-base text-gray-700 dark:text-slate-300">
              {mode === "export" ? t.backupCreating : t.backupImporting}
            </Text>
          </View>
        ) : (
          <>
            <View className="flex-row items-center justify-between px-5 py-4 border-b border-gray-100 dark:border-zinc-800">
              <Text className="text-lg font-semibold text-gray-900 dark:text-white">
                {mode === "export" ? t.backupExport : t.backupImport}
              </Text>
              <TouchableOpacity onPress={onClose}>
                <Ionicons name="close" size={24} color={isDark ? "#a1a1aa" : "#6b7280"} />
              </TouchableOpacity>
            </View>
            <View className="flex-1 px-5 py-4 gap-4">
              <View className="bg-amber-50 dark:bg-amber-950 border border-amber-200 dark:border-amber-900 rounded-2xl p-3 flex-row items-start gap-2">
                <Ionicons name="warning-outline" size={18} color="#d97706" />
                <Text className="flex-1 text-sm text-amber-800 dark:text-amber-300">
                  {mode === "export" ? t.backupNoRecoveryWarning : t.backupReplaceWarning}
                </Text>
              </View>
              <View>
                <Text className="text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t.backupPassword}</Text>
                <TextInput
                  className={inputClass} value={password}
                  onChangeText={(v) => { setPassword(v); setError(""); }}
                  secureTextEntry autoCapitalize="none" autoCorrect={false} autoFocus
                />
              </View>
              {mode === "export" && (
                <View>
                  <Text className="text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">{t.backupPasswordRepeat}</Text>
                  <TextInput
                    className={inputClass} value={repeat}
                    onChangeText={(v) => { setRepeat(v); setError(""); }}
                    secureTextEntry autoCapitalize="none" autoCorrect={false}
                  />
                </View>
              )}
              {error ? <Text className="text-xs text-red-500">{error}</Text> : null}
            </View>
            <View className="px-5 pb-8 pt-3 border-t border-gray-100 dark:border-zinc-800">
              <TouchableOpacity
                onPress={handleSubmit}
                className={`rounded-xl py-3.5 items-center ${mode === "export" ? "bg-blue-600" : "bg-red-600"}`}
              >
                <Text className="text-white font-semibold text-base">
                  {mode === "export" ? t.backupCreate : t.import}
                </Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
