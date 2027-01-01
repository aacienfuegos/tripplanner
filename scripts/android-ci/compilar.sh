#!/usr/bin/env bash
# Compila la APK de release de una variante, solo para x86_64 (el emulador).
#
#   compilar.sh <base|cabeza> <full|dive-public> <directorio de salida>
#
# "cabeza" es el commit que ha descargado la CI (en un PR, su mezcla con la rama
# de destino) y "base", el primer padre de ese commit: la rama de destino sin
# el PR. Las dos van firmadas con la clave de depuración de la plantilla de
# Expo, que es pública y siempre la misma, así que una se instala sobre la otra.
set -euo pipefail

version=${1:?Falta la versión: base o cabeza}
variante=${2:?Falta la variante: full o dive-public}
salida=${3:?Falta el directorio de salida}

case "$variante" in full | dive-public) ;; *) echo "Variante desconocida: $variante" >&2; exit 2 ;; esac
mkdir -p "$salida"
salida=$(cd "$salida" && pwd)
raiz=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)

case "$version" in
  cabeza) arbol=$raiz ;;
  base)
    arbol="${RUNNER_TEMP:-/tmp}/android-ci-base"
    git -C "$raiz" worktree add --detach "$arbol" 'HEAD^1'
    ;;
  *) echo "Versión desconocida: $version" >&2; exit 2 ;;
esac
echo "Versión $version: $(git -C "$arbol" log -1 --format='%H %s')"

# app.config.ts se evalúa dos veces: en expo prebuild y dentro de Gradle.
export APP_VARIANT=$variante SYNC_ENABLED=false EXPO_NO_TELEMETRY=1 CI=1

cd "$arbol"
npm ci

# La plantilla es la del paquete expo del lockfile. Con --template, expo no cae
# a descargar otra del registry si no la encuentra.
cd apps/android
plantilla=$(node -p "require.resolve('expo/template.tgz')")
npx --no-install expo prebuild --platform android --no-install --template "$plantilla"

# El SDK 58 de Expo activa R8 en release y app.config.ts lo apaga. En la base
# solo se enseña: con el SDK 57 la propiedad no existe.
propiedad=android.enableMinifyInReleaseBuilds
minify=$(sed -n "s/^$propiedad=//p" android/gradle.properties)
echo "$propiedad en $version: ${minify:-sin definir}"
if [ "$version" = cabeza ] && [ "$minify" != false ]; then
  echo "R8 tiene que estar apagado: $propiedad=false" >&2
  exit 1
fi

cd android
# Gradle reintenta los cortes de red y los 5xx, 408 y 429 de los repositorios,
# pero por defecto se rinde en unos 3 s. Con 8 intentos aguanta unos 2 minutos.
# Un error de compilación no se reintenta.
./gradlew assembleRelease --no-daemon --stacktrace \
  -Dorg.gradle.internal.network.retry.max.attempts=8 \
  -PreactNativeArchitectures=x86_64
cp app/build/outputs/apk/release/app-release.apk "$salida/$version.apk"
ls -l "$salida"
