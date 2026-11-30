/**
 * ProContext — si el usuario tiene Pro. Qué da Pro está en src/lib/pro-limits.ts.
 *
 * La variante full (TripPlanner) tiene Pro siempre, sin compra. En Sub
 * (dive-public) aún no hay compra: fuera de desarrollo es gratis.
 * En desarrollo, el interruptor de ajustes (setIsPro) cambia el valor en
 * las dos variantes para poder probar los bloqueos.
 */
import React, { createContext, useContext, useState } from "react";
import { Alert } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import { canEditEquipment } from "@/lib/pro-limits";
import { useT } from "@/contexts/I18nContext";

export const PRO_ALWAYS_ON = Constants.expoConfig?.extra?.appVariant === "full";

interface ProContextValue {
  isPro: boolean;
  setIsPro?: (value: boolean) => void;
}

const ProContext = createContext<ProContextValue | null>(null);

export function ProProvider({ children }: { children: React.ReactNode }) {
  const [devPro, setDevPro] = useState(PRO_ALWAYS_ON);
  const value: ProContextValue = __DEV__
    ? { isPro: devPro, setIsPro: setDevPro }
    : { isPro: PRO_ALWAYS_ON };

  return <ProContext.Provider value={value}>{children}</ProContext.Provider>;
}

export function usePro(): ProContextValue {
  const ctx = useContext(ProContext);
  if (!ctx) throw new Error("usePro must be used within ProProvider");
  return ctx;
}

type GatedFeature = "equipment";

const GATES: Record<GatedFeature, (isPro: boolean) => boolean> = {
  equipment: canEditEquipment,
};

export function useProGate() {
  const { isPro } = usePro();
  const { t } = useT();
  const router = useRouter();

  function requirePro(feature: GatedFeature, action: () => void) {
    if (GATES[feature](isPro)) {
      action();
      return;
    }
    const messages: Record<GatedFeature, { title: string; msg: string }> = {
      equipment: { title: t.proFeatureTitle(t.diveEquipmentTab), msg: t.proEquipmentMsg },
    };
    Alert.alert(messages[feature].title, messages[feature].msg, [
      { text: t.cancel, style: "cancel" },
      { text: t.viewPro, onPress: () => router.push("/pro") },
    ]);
  }

  return { requirePro };
}
