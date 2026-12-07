#!/usr/bin/env bash
# Carga la demo masiva del checkpoint final (ver scripts/seed-demo.mjs).
#
#   scripts/seed-demo.sh            # producción (docker-compose.prod.yml + .env)
#   scripts/seed-demo.sh --local    # stack local (docker-compose.yml + .env.local)
#   scripts/seed-demo.sh -y         # sin pedir confirmación
#
# Pasos: 1) fase API con Node dentro de la red del compose (no hace falta Node
# instalado), 2) fechas en Postgres, 3) historial en Cassandra, 4) reindexa la
# búsqueda de mensajes. No borra nada: solo agrega filas y actualiza fechas de
# los registros que creó la demo.
set -euo pipefail

cd "$(dirname "$0")/.."

LOCAL=0
YES=0
for arg in "$@"; do
  case "$arg" in
    --local) LOCAL=1 ;;
    -y|--yes) YES=1 ;;
    *) echo "Opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

if [[ $LOCAL == 1 ]]; then
  COMPOSE=(docker compose --env-file .env.local -f docker-compose.yml)
else
  COMPOSE=(docker compose -f docker-compose.prod.yml)
fi
KEYSPACE=${CASSANDRA_KEYSPACE:-discordia_messaging}
OUT=${OUT_DIR:-$HOME/seed-demo-out}

step() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

GATEWAY=$("${COMPOSE[@]}" ps -q gateway)
[[ -n $GATEWAY ]] || die "el gateway no está corriendo"
NETWORK=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' "$GATEWAY" | awk '{print $1}')
for svc in postgres cassandra; do
  [[ -n $("${COMPOSE[@]}" ps -q "$svc") ]] || die "$svc no está corriendo"
done

echo "Se va a cargar la demo masiva (unos 56 usuarios, 7 servidores y ~4 meses de historial)."
echo "Compose: ${COMPOSE[*]}  |  red: $NETWORK  |  salida: $OUT"
if [[ $YES != 1 ]]; then
  read -r -p "¿Continuar? [s/N] " answer
  [[ $answer =~ ^[sSyY]$ ]] || { echo "Cancelado."; exit 0; }
fi

if [[ -e $OUT/history.cql ]]; then
  die "$OUT ya tiene una corrida anterior; moverla o borrarla antes de seguir"
fi
mkdir -p "$OUT"

step "1/4 Fase API (usuarios, servidores, roles, mensajes recientes)"
set +e
docker run --rm --network "$NETWORK" \
  -v "$PWD/scripts:/s:ro" -v "$OUT:/out" \
  -e API_URL=http://gateway:3000 -e OUT_DIR=/out -e CASSANDRA_KEYSPACE="$KEYSPACE" \
  ${DEMO_PASSWORD:+-e DEMO_PASSWORD="$DEMO_PASSWORD"} ${HISTORY_DAYS:+-e HISTORY_DAYS="$HISTORY_DAYS"} \
  --user "$(id -u):$(id -g)" \
  node:22-alpine node /s/seed-demo.mjs
status=$?
set -e
if [[ $status == 3 ]]; then echo "La demo ya estaba cargada: no se tocaron las bases."; exit 0; fi
[[ $status == 0 ]] || die "falló la fase API (código $status); las bases no recibieron el historial"
for f in users.sql servers.sql history.cql; do [[ -s $OUT/$f ]] || die "falta $OUT/$f"; done

step "2/4 Fechas en Postgres (usuarios, servidores, ingresos)"
"${COMPOSE[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d "$POSTGRES_DB"' < "$OUT/users.sql"
"${COMPOSE[@]}" exec -T postgres sh -c 'psql -v ON_ERROR_STOP=1 -q -U "$POSTGRES_USER" -d discordia_servers' < "$OUT/servers.sql"

step "3/4 Historial en Cassandra ($(grep -c 'messages_by_channel' "$OUT/history.cql") mensajes, tarda unos minutos)"
"${COMPOSE[@]}" cp "$OUT/history.cql" cassandra:/tmp/seed-demo-history.cql
"${COMPOSE[@]}" exec -T cassandra cqlsh -f /tmp/seed-demo-history.cql
"${COMPOSE[@]}" exec -T cassandra rm -f /tmp/seed-demo-history.cql

step "4/4 Reindexando la búsqueda de mensajes"
"${COMPOSE[@]}" exec -T cassandra cqlsh -e "DELETE FROM $KEYSPACE.message_search_jobs WHERE job = 'message-search-v1';"
"${COMPOSE[@]}" run --rm messaging-search-backfill || echo "AVISO: falló el reindexado; el historial se ve igual, pero la búsqueda no lo encuentra"

step "Listo"
cat "$OUT/summary.txt"
