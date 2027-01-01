import type { ReactNode } from "react";
import { KeyboardAvoidingView, Platform } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

interface Props {
  children: ReactNode;
  className?: string;
}

/**
 * Contenido de un `Modal` a pantalla completa, fuera de las barras del sistema.
 *
 * Android dibuja la app de borde a borde y un `Modal` es otra ventana: no hereda
 * los márgenes de la pantalla que lo abre. El `SafeAreaView` tiene que envolver
 * el contenido: uno vacío mide 0 de alto y entonces no reserva ningún hueco.
 */
export default function ModalScreen({ children, className = "bg-white dark:bg-zinc-950" }: Props) {
  return (
    <SafeAreaView edges={["top", "bottom"]} className={`flex-1 ${className}`}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} className="flex-1">
        {children}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
