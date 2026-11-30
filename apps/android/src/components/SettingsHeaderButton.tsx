import { TouchableOpacity } from "react-native";
import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useColorScheme } from "nativewind";
import { useT } from "@/contexts/I18nContext";

export default function SettingsHeaderButton() {
  const router = useRouter();
  const { t } = useT();
  const { colorScheme } = useColorScheme();

  return (
    <TouchableOpacity onPress={() => router.push("/settings")} className="mr-1 p-1" accessibilityLabel={t.settings}>
      <Ionicons name="settings-outline" size={22} color={colorScheme === "dark" ? "#f1f5f9" : "#374151"} />
    </TouchableOpacity>
  );
}
