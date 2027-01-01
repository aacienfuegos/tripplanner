import type { ComponentProps } from "react";
import type { ColorValue } from "react-native";
import { Ionicons } from "@expo/vector-icons";

interface Props {
  name: ComponentProps<typeof Ionicons>["name"];
  color: ColorValue;
  size: number;
}

/**
 * Icono de una pestaña. El color es siempre uno de los `tabBar*TintColor` del
 * layout, que son cadenas, pero expo-router lo tipa como `ColorValue` y
 * `Ionicons` no admite todo lo que cabe ahí.
 */
export default function TabBarIcon({ name, color, size }: Props) {
  return <Ionicons name={name} size={size} color={color as string} />;
}
