#!/bin/sh
# Real production Compose + Caddy/Gateway/Billing, isolated DB and NO external network.
set -eu
infra_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$infra_dir"
test_dir=$(mktemp -d)
test_project="discordia-billing-prod-test-$$-$(date +%s)"
node test/billing-production-fixture.mjs "$test_dir/fixture.env"
# Export only the generated example/test values, overriding any shell credentials.
set -a
. "$test_dir/fixture.env"
set +a
compose() {
  docker compose --project-name "$test_project" --env-file "$test_dir/fixture.env" \
    -f docker-compose.prod.yml -f test/billing-prod-compose.yml "$@"
}
cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$test_project-billing" "$test_project-billing-migrate" \
    "$test_project-gateway" >/dev/null 2>&1 || true
  rm -f "$test_dir/fixture.env"
  rmdir "$test_dir"
}
trap cleanup EXIT
trap 'exit 1' INT TERM
compose config --quiet
compose build billing-migrate billing gateway
# Initialized-volume case: other service data must survive provisioning + migrations.
compose up -d --wait --wait-timeout 120 postgres
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U discordia -d postgres \
  -c 'CREATE DATABASE untouched_service' >/dev/null
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U discordia -d untouched_service \
  -c 'CREATE TABLE sentinel(id int PRIMARY KEY); INSERT INTO sentinel VALUES (92)' >/dev/null
compose up -d --wait --wait-timeout 240 billing caddy
compose exec -T caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
compose exec -T gateway node <<'JS'
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const jwt = require('jsonwebtoken');
let stage = 'JWT';
(async () => {
  const base = 'http://api.billing.test';
  const token = jwt.sign({ sub: 'f597a546-7de1-4d17-936e-06293cb1f814', rol: 'user', type: 'access' }, process.env.JWT_SECRET);
  const headers = { Host: 'api.billing.test', Authorization: 'Bearer ' + token, 'x-user-id': 'forged-owner' };
  assert.equal((await fetch(base + '/billing/plans', { headers: { Host: 'api.billing.test', 'x-user-id': 'forged-owner' } })).status, 401);
  stage = 'catalog';
  const catalogResponse = await fetch(base + '/billing/plans', { headers });
  assert.equal(catalogResponse.status, 200);
  const catalog = await catalogResponse.json();
  assert.equal(catalog.data[0].code, 'premium-monthly');
  assert.equal(catalog.data[0].amountMinor, '999999');
  stage = 'benefits';
  const benefits = await fetch(base + '/billing/me/premium/benefits', { headers });
  assert.equal(benefits.status, 200);
  assert.deepEqual((await benefits.json()).data, { active: false, validUntil: null });
  const path = '/billing/webhooks/mercadopago?type=unsupported_probe&data.id=123456';
  stage = 'webhook HMAC';
  const body = JSON.stringify({ type: 'unsupported_probe', data: { id: '123456' } });
  const ts = String(Date.now());
  const requestId = 'isolated-proxy-test';
  const signature = createHmac('sha256', 'a'.repeat(64)).update(`id:123456;request-id:${requestId};ts:${ts};`).digest('hex');
  const webhookHeaders = { Host: 'api.billing.test', 'Content-Type': 'application/json', 'X-Request-Id': requestId };
  assert.equal((await fetch(base + path, { method: 'POST', headers: webhookHeaders, body })).status, 401);
  assert.equal((await fetch(base + path, { method: 'POST', headers: { ...webhookHeaders, 'X-Signature': `ts=${ts},v1=${'0'.repeat(64)}` }, body })).status, 401);
  assert.equal((await fetch(base + path, { method: 'POST', headers: { ...webhookHeaders, 'X-Signature': `ts=${ts},v1=${signature}` }, body })).status, 200);
  stage = 'non-exact routes';
  // Non-exact paths cannot use the direct callback listener, even with JWT.
  assert.equal((await fetch(base + '/billing/webhooks/mercadopago/', { method: 'POST', headers })).status, 404);
  assert.equal((await fetch(base + '/billing/webhooks/other', { method: 'POST', headers })).status, 404);
  console.log('PASS: production Caddy exact route, HMAC preserved, Gateway JWT and read-only Billing queries');
})().catch((error) => { console.error('Production routing test failed:', stage, error.message); process.exitCode = 1; });
JS
before=$(compose exec -T postgres psql -U discordia -d discordia_billing -Atc 'SELECT id FROM "SubscriptionPlan" WHERE code = '\''premium-monthly'\''')
compose run --rm --no-deps billing-db
compose run --rm --no-deps billing-migrate
after=$(compose exec -T postgres psql -U discordia -d discordia_billing -Atc 'SELECT id FROM "SubscriptionPlan" WHERE code = '\''premium-monthly'\''')
[ "$before" = "$after" ]
[ "$(compose exec -T postgres psql -U discordia -d untouched_service -Atc 'SELECT id FROM sentinel')" = 92 ]
compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
echo 'PASS: restricted migrations + idempotent seed/provisioning, existing service data preserved, Caddy reload'
