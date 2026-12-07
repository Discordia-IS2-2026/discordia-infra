#!/usr/bin/env bash
# Corre la prueba de carga de mensajería (load-tests/chat-realtime.js) con k6 en
# Docker, contra el gateway del stack ya levantado.
#
#   scripts/load-test.sh                        perfil por defecto (50 usuarios, 10 msg/s)
#   USERS=200 SEND_RATE=20 scripts/load-test.sh  más carga
#
# Variables: API_URL (http://localhost:3000), USERS, SEND_RATE, HISTORY_RATE,
# HOLD_SECONDS, RUN_ID, CHAT_URL (default API_URL), K6_IMAGE (grafana/k6:2.4.0).
#
# El resumen queda en load-tests/results/summary-<RUN_ID>.json.

set -euo pipefail

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RESULTS_DIR="$INFRA_DIR/load-tests/results"
K6_IMAGE="${K6_IMAGE:-grafana/k6:2.4.0}"
RUN_ID="${RUN_ID:-$(date +%Y%m%d-%H%M%S)}"

mkdir -p "$RESULTS_DIR"

# --network host: el gateway escucha en 127.0.0.1:3000 del host.
exec docker run --rm -i \
  --network host \
  --user "$(id -u):$(id -g)" \
  -v "$INFRA_DIR/load-tests:/scripts:ro" \
  -v "$RESULTS_DIR:/results" \
  -e API_URL="${API_URL:-http://localhost:3000}" \
  -e CHAT_URL="${CHAT_URL:-}" \
  -e USERS="${USERS:-50}" \
  -e SEND_RATE="${SEND_RATE:-10}" \
  -e HISTORY_RATE="${HISTORY_RATE:-20}" \
  -e HOLD_SECONDS="${HOLD_SECONDS:-120}" \
  -e RUN_ID="$RUN_ID" \
  "$K6_IMAGE" run /scripts/chat-realtime.js
