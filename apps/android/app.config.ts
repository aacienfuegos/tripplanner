import type { ExpoConfig, ConfigContext } from "expo/config";
import { withGradleProperties } from "expo/config-plugins";

type AppVariant = "full" | "dive-public";

const APP_VARIANT: AppVariant = process.env.APP_VARIANT === "dive-public" ? "dive-public" : "full";
const SYNC_ENABLED = process.env.SYNC_ENABLED === "true";

// Canal y número de build de las APK de GitHub (.github/workflows/android-apk.yml).
// Sin APP_CHANNEL (build local y los de EAS para Play) el paquete va sin sufijo:
// los paquetes sin sufijo son solo para Play, que firma con otra clave.
type AppChannel = "local" | "develop" | "main";

function readChannel(): AppChannel {
  const value = process.env.APP_CHANNEL;
  if (value === undefined || value === "") return "local";
  if (value === "develop" || value === "main") return value;
  throw new Error(`APP_CHANNEL no válido: ${JSON.stringify(value)} (develop | main)`);
}

// Un valor no válido falla en vez de caer al 1: con versionCode 1 la APK
// no se instalaría encima de la anterior.
function readBuildNumber(): number | null {
  const value = process.env.APP_BUILD_NUMBER;
  if (value === undefined || value === "") return null;
  if (!/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`APP_BUILD_NUMBER no válido: ${JSON.stringify(value)} (entero positivo)`);
  }
  return Number(value);
}

const APP_CHANNEL = readChannel();
const APP_BUILD_NUMBER = readBuildNumber();
const APP_COMMIT = process.env.APP_COMMIT || null;

// Ambos módulos (Trips y Dives) se compilan en todas las variantes — la
// diferencia es solo identidad de store + ruta por defecto + inclusión de
// sync, no scope de features. Ver issue #288.
const VARIANTS: Record<
  AppVariant,
  {
    name: string;
    slug: string;
    scheme: string;
    androidPackage: string;
    assetsDir: string;
    backgroundColor: string;
  }
> = {
  full: {
    name: "TripPlanner",
    slug: "tripplanner",
    scheme: "tripplanner",
    androidPackage: "com.aacienfuegos.tripplanner",
    assetsDir: "./assets/full",
    backgroundColor: "#1D6FDC",
  },
  "dive-public": {
    name: "Sub",
    slug: "sub",
    scheme: "sub",
    androidPackage: "com.aacienfuegos.sub",
    assetsDir: "./assets/sub",
    backgroundColor: "#0B4965",
  },
};

// Expo activa R8 en release desde el SDK 58 y puede quitar código que se usa por
// reflexión. Ver "R8 apagado en Android" en docs/tecnico.md.
const R8_PROPERTY = "android.enableMinifyInReleaseBuilds";

const withoutR8 = (config: ExpoConfig): ExpoConfig =>
  withGradleProperties(config, (mod) => {
    mod.modResults = mod.modResults.filter((item) => item.type !== "property" || item.key !== R8_PROPERTY);
    mod.modResults.push({ type: "property", key: R8_PROPERTY, value: "false" });
    return mod;
  });

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = VARIANTS[APP_VARIANT];
  const name = APP_CHANNEL === "develop" ? `${variant.name} dev` : variant.name;
  const androidPackage =
    APP_CHANNEL === "local" ? variant.androidPackage : `${variant.androidPackage}.${APP_CHANNEL}`;

  return withoutR8({
    ...config,
    name,
    slug: variant.slug,
    version: APP_BUILD_NUMBER === null ? "1.0.0" : `1.0.${APP_BUILD_NUMBER}`,
    orientation: "portrait",
    scheme: variant.scheme,
    icon: `${variant.assetsDir}/icon.png`,
    userInterfaceStyle: "automatic",
    android: {
      adaptiveIcon: {
        foregroundImage: `${variant.assetsDir}/adaptive-icon.png`,
        backgroundColor: variant.backgroundColor,
      },
      package: androidPackage,
      ...(APP_BUILD_NUMBER === null ? {} : { versionCode: APP_BUILD_NUMBER }),
      allowBackup: false,
    },
    plugins: [
      "expo-router",
      [
        "expo-sqlite",
        {
          enableFTS: false,
          useSQLCipher: false,
        },
      ],
      "@react-native-community/datetimepicker",
      "expo-secure-store",
      "expo-iap",
      "expo-localization",
      "expo-status-bar",
      [
        "expo-splash-screen",
        {
          image: `${variant.assetsDir}/splash-icon.png`,
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: variant.backgroundColor,
        },
      ],
    ],
    experiments: {
      typedRoutes: true,
    },
    extra: {
      appVariant: APP_VARIANT,
      syncEnabled: SYNC_ENABLED,
      channel: APP_CHANNEL,
      commit: APP_COMMIT,
    },
  });
};
