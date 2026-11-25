#!/bin/sh
# Infra feature gate, not a payment implementation. Never print secret values.
set -eu
case "${BILLING_POINTS_ENABLED:-false}" in
  false)
    # Billing validates even partially configured providers. Ignore dormant point
    # settings so they cannot prevent Premium from starting.
    unset MERCADOPAGO_POINTS_ACCESS_TOKEN MERCADOPAGO_POINTS_BACK_URL \
      MERCADOPAGO_POINTS_COLLECTOR_ID MERCADOPAGO_POINTS_APPLICATION_ID \
      MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET MERCADOPAGO_POINTS_LIVE_MODE \
      MERCADOPAGO_POINTS_TIMEOUT_MS POINTS_INTENT_TTL_MINUTES
    export POINTS_CHECKOUT_ENABLED=false
    ;;
  true)
    : "${MERCADOPAGO_POINTS_ACCESS_TOKEN:?Missing points access token}"
    : "${MERCADOPAGO_POINTS_BACK_URL:?Missing points back URL}"
    : "${MERCADOPAGO_POINTS_COLLECTOR_ID:?Missing points collector ID}"
    : "${MERCADOPAGO_POINTS_APPLICATION_ID:?Missing points application ID}"
    : "${MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET:?Missing points HMAC secret}"
    : "${MERCADOPAGO_POINTS_LIVE_MODE:?Missing points live mode}"
    ;;
  *) echo 'BILLING_POINTS_ENABLED must be true or false' >&2; exit 1 ;;
esac
# Operational CLI writes never belong in a runtime/deployment environment.
unset POINTS_CLI_ALLOW_WRITES
exec node dist/index.js
