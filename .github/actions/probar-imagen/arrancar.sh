#!/usr/bin/env bash
# Arranca la imagen como en staging y comprueba que el servidor no llega a terceros.
# Uso: arrancar.sh <imagen>
set -euo pipefail

imagen="$1"
contenedor=tripplanner-prueba
# Los mismos que corta ci.yml. El /etc/hosts del runner no llega al contenedor.
terceros=(
  nominatim.openstreetmap.org
  open.er-api.com
  api.resend.com
  tiles.openfreemap.org
  openmaptiles.github.io
)

hosts=(--add-host "host.docker.internal=host-gateway")
for h in "${terceros[@]}"; do hosts+=(--add-host "$h=127.0.0.1"); done

docker run -d --name "$contenedor" -p 127.0.0.1:3000:3000 "${hosts[@]}" \
  -e DATABASE_URL=postgresql://tripplanner:tripplanner@host.docker.internal:5432/tripplanner \
  -e AUTH_SECRET=ci-placeholder \
  -e AUTH_URL=http://localhost:3000 \
  -e AUTH_TRUST_HOST=true \
  -e ALLOW_DEV_LOGIN=true \
  -e SEED_ON_BOOT=true \
  -e DEV_ADMIN_EMAIL=admin@dev.local \
  -e DEV_ADMIN_PASSWORD=e2e-solo-ci \
  -e DEV_TESTER_PASSWORD=e2e-tester-solo-ci \
  "$imagen"

for _ in {1..60}; do
  estado=$(docker inspect --format '{{.State.Status}} {{.State.Health.Status}}' "$contenedor")
  if [[ "$estado" == "running healthy" ]]; then break; fi
  if [[ "$estado" == exited* ]]; then break; fi
  sleep 3
done
if [[ "$estado" != "running healthy" ]]; then
  echo "::error::la imagen no ha arrancado: $estado"
  exit 1
fi

# El entrypoint sigue adelante si el seed falla; aquí es un fallo.
registro=$(docker logs "$contenedor" 2>&1)
if [[ "$registro" == *"El seed ha fallado"* ]]; then
  echo "::error::el seed ha fallado al arrancar la imagen"
  exit 1
fi

docker exec -i "$contenedor" node - "${terceros[@]}" \
  < "$(dirname "${BASH_SOURCE[0]}")/terceros-cortados.cjs"
