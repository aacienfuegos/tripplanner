#!/usr/bin/env bash
# Comprueba sobre la imagen que el arreglo está dentro. Cada hotfix lo cambia para exigir la versión
# corregida o que cada entrada vulnerable esté cerrada; sin hotfix, solo enseña la versión de Node.
# Uso: scripts/hotfix-comprobar.sh <imagen> <url>
#   <imagen>  la que se prueba, para leer versiones dentro de ella
#   <url>     donde ya está respondiendo, para comprobar entradas
set -euo pipefail

imagen="$1"
url="$2"

echo "Node en la imagen: $(docker run --rm --entrypoint node "$imagen" --version)"
curl -fsS "$url/api/health"
echo
