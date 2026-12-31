#!/usr/bin/env bash
# Arranca un emulador y pasa prueba.mjs con las APK de una variante.
#
#   emulador.sh <full|dive-public> <directorio con base.apk y cabeza.apk> <directorio de resultados>
#
# Pensado para el runner de la CI: instala paquetes en el SDK de Android y abre
# /dev/kvm. Deja en el directorio de resultados las capturas y los logs.
set -euo pipefail

variante=${1:?Falta la variante: full o dive-public}
apks=${2:?Falta el directorio de las APK}
resultados=${3:?Falta el directorio de resultados}
aqui=$(cd "$(dirname "$0")" && pwd)
sdk=${ANDROID_HOME:?Falta ANDROID_HOME}

# AOSP, sin Google Play: /pro tiene que funcionar sin él, y esta imagen admite
# adb root, que hace falta para mirar la base y el fichero que se comparte.
imagen='system-images;android-36;default;x86_64'

mkdir -p "$resultados"
resultados=$(cd "$resultados" && pwd)
for f in base cabeza; do
  [ -s "$apks/$f.apk" ] || { echo "Falta $apks/$f.apk" >&2; exit 1; }
done

node --test "$aqui"/*.test.mjs

[ -e /dev/kvm ] || { echo "Este runner no tiene /dev/kvm: el emulador no arrancaría a tiempo." >&2; exit 1; }
[ -w /dev/kvm ] || sudo chmod 666 /dev/kvm
[ -w "$sdk" ] || sudo chown -R "$(id -u):$(id -g)" "$sdk"

herramientas="$sdk/cmdline-tools/latest/bin"
# yes acaba con SIGPIPE cuando sdkmanager termina: su código no cuenta.
set +o pipefail
yes | "$herramientas/sdkmanager" --licenses > "$resultados/sdkmanager.log" 2>&1 || true
yes | "$herramientas/sdkmanager" --install emulator platform-tools "$imagen" >> "$resultados/sdkmanager.log" 2>&1 ||
  { tail -n 40 "$resultados/sdkmanager.log"; exit 1; }
set -o pipefail
export PATH="$sdk/platform-tools:$sdk/emulator:$PATH"

export ANDROID_AVD_HOME="${RUNNER_TEMP:-/tmp}/android-ci-avd"
mkdir -p "$ANDROID_AVD_HOME"
echo no | "$herramientas/avdmanager" create avd --force --name prueba --package "$imagen" --device pixel_6
# Con teclado físico no sale el de la pantalla, que taparía los botones.
cat >> "$ANDROID_AVD_HOME/prueba.avd/config.ini" <<'INI'
hw.keyboard=yes
hw.ramSize=4096
disk.dataPartition.size=6G
INI

emulator -avd prueba -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics \
  -gpu swiftshader_indirect -camera-back none -camera-front none -timezone Etc/UTC \
  > "$resultados/emulador.log" 2>&1 &
emulador=$!
trap 'kill "$emulador" 2>/dev/null || true; wait "$emulador" 2>/dev/null || true' EXIT

arrancado=
for _ in $(seq 1 120); do
  kill -0 "$emulador" 2>/dev/null || break
  if [ "$(timeout 10 adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ]; then
    arrancado=1
    break
  fi
  sleep 5
done
if [ -z "$arrancado" ]; then
  echo "El emulador no ha terminado de arrancar." >&2
  tail -n 60 "$resultados/emulador.log" >&2
  exit 1
fi

node "$aqui/prueba.mjs" "$variante" "$apks" "$resultados"
