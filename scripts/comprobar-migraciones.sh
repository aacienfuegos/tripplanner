#!/usr/bin/env bash
# Comprueba que la imagen lleva el motor de Prisma: aplica las migraciones a una base vacía desde
# una red sin salida a internet.
# Uso: scripts/comprobar-migraciones.sh <imagen>
set -euo pipefail

imagen="$1"
red="migraciones-$$"
base="migraciones-db-$$"

limpiar() {
  docker rm -f "$base" >/dev/null 2>&1 || true
  docker network rm "$red" >/dev/null 2>&1 || true
}
trap limpiar EXIT

docker network create --internal "$red" >/dev/null
docker run -d --name "$base" --network "$red" \
  -e POSTGRES_USER=tripplanner -e POSTGRES_PASSWORD=tripplanner -e POSTGRES_DB=tripplanner \
  postgres:16 >/dev/null

# Por TCP: durante la inicialización, Postgres solo escucha en el socket.
for _ in {1..30}; do
  if docker exec "$base" pg_isready -q -h 127.0.0.1 -U tripplanner; then break; fi
  sleep 1
done
docker exec "$base" pg_isready -h 127.0.0.1 -U tripplanner

# Si la red tuviera salida, Prisma bajaría el motor y la prueba daría verde en falso.
if docker run --rm --network "$red" --entrypoint node "$imagen" \
  -e 'fetch("https://binaries.prisma.sh/").then(() => process.exit(0), () => process.exit(1))'; then
  echo "::error::la red de la prueba tiene salida a internet"
  exit 1
fi

docker run --rm --network "$red" \
  -e DATABASE_URL="postgresql://tripplanner:tripplanner@$base:5432/tripplanner" \
  --entrypoint /app/node_modules/.bin/prisma "$imagen" migrate deploy

esperadas=$(docker run --rm --network none --entrypoint sh "$imagen" -c 'ls -d prisma/migrations/*/ | wc -l')
aplicadas=$(docker exec "$base" psql -U tripplanner -d tripplanner -tAc \
  'select count(*) from _prisma_migrations where finished_at is not null')
if [[ "$esperadas" -eq 0 || "$aplicadas" -ne "$esperadas" ]]; then
  echo "::error::aplicadas $aplicadas migraciones de $esperadas"
  exit 1
fi
echo "Aplicadas las $aplicadas migraciones sin salida a internet"
