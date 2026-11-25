#!/bin/sh
# Real local images + isolated PostgreSQL/Redis; never touches the active stack.
set -eu
infra_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$infra_dir"
test_project="discordia-billing-integration-$$-$(date +%s)"
compose() {
  docker compose --project-name "$test_project" --env-file .env.local.example \
    -f docker-compose.yml -f test/billing-compose.yml "$@"
}
cleanup() {
  compose down --volumes --remove-orphans >/dev/null 2>&1 || true
  docker image rm "$test_project-billing" "$test_project-billing-migrate" \
    "$test_project-gateway" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM
compose config --quiet
compose build billing-migrate billing gateway
compose up -d --wait --wait-timeout 240 gateway
compose exec -T gateway node <<'JS'
const jwt=require('jsonwebtoken');
const assert=require('node:assert/strict');
(async()=>{
  const token=jwt.sign({sub:'f597a546-7de1-4d17-936e-06293cb1f814',rol:'user',type:'access'},process.env.JWT_SECRET);
  const base='http://127.0.0.1:3000';
  assert.equal((await fetch(base+'/billing/plans')).status,401);
  const headers={Authorization:'Bearer '+token,'x-user-id':'forged-identity'};
  const plans=await fetch(base+'/billing/plans',{headers});
  assert.equal(plans.status,200);
  const catalog=await plans.json();
  assert.equal(catalog.data[0].code,'premium-monthly');
  assert.equal(catalog.data[0].amountMinor,'999999');
  const subscription=await fetch(base+'/billing/me/premium/subscription',{headers});
  assert.equal(subscription.status,200);
  assert.equal((await subscription.json()).data,null);
  const benefits=await fetch(base+'/billing/me/premium/benefits',{headers});
  assert.equal(benefits.status,200);
  assert.deepEqual((await benefits.json()).data,{active:false,validUntil:null});
  const packages=await fetch(base+'/billing/point-packages',{headers});
  assert.equal(packages.status,200);
  assert.deepEqual((await packages.json()).data.map(p=>[p.code,p.points,p.amountMinor]),[
    ['points-basic','100','100000'],['points-large','1200','1000000'],['points-max','2600','2000000'],['points-popular','550','500000'],
  ]);
  assert.equal((await fetch(base+'/billing/point-packages')).status,401);
  assert.equal((await fetch(base+'/billing/me/wallet',{headers})).status,200);
  assert.equal((await fetch(base+'/billing/me/wallet/movements',{headers})).status,200);
  assert.equal((await fetch(base+'/billing/me/point-purchases/11111111-1111-4111-8111-111111111111',{headers})).status,404);
  assert.equal((await fetch(base+'/billing/webhooks/mercadopago',{method:'POST'})).status,404);
  assert.equal((await fetch(base+'/billing/webhooks/mercadopago/points',{method:'POST'})).status,404);
  console.log('PASS: local Gateway + Billing + restricted DB, Premium and four Points packages, disabled partial configuration isolated');
})().catch(()=>{console.error('Billing Compose integration failed');process.exitCode=1;});
JS
compose exec -T billing node -e "fetch('http://127.0.0.1:4060/readyz').then(r=>{if(r.status!==200)process.exit(1)})"
