import Constants from "expo-constants";

// Único sitio que decide qué herramientas de prueba salen en la app.
// channel y appVariant los fija app.config.ts al compilar y van dentro de la
// APK firmada: no cambian sin volver a firmar, y sin expo-updates no hay OTA
// que reescriba Constants.expoConfig.
const extra = Constants.expoConfig?.extra;

// Sección de desarrollo de Ajustes y botón de cargar los datos de prueba.
export const DEV_TOOLS: boolean = __DEV__ || extra?.channel === "develop";

// Interruptor de Pro. En las APK de develop, solo en TripPlanner, donde Pro ya
// es gratuito (PRO_ALWAYS_ON) y solo sirve para apagarlo: Sub dev es pública y
// no puede dar Pro gratis (decisión de Andrés del 2026-12-26).
export const DEV_PRO_TOGGLE: boolean =
  __DEV__ || (extra?.channel === "develop" && extra?.appVariant === "full");
