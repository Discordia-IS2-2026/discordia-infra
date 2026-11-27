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
    "$test_project-gateway" "$test_project-users" >/dev/null 2>&1 || true
}
trap cleanup EXIT
trap 'exit 1' INT TERM
compose config --quiet
compose build billing-migrate billing gateway users
compose up -d --wait --wait-timeout 240 --scale gateway=2 gateway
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

# Synthetic identities in this project's disposable PostgreSQL ONLY. No ledger writes.
compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U discordia -d discordia <<'SQL'
INSERT INTO users (id, name, email, role, status) VALUES
 ('11111111-1111-4111-8111-111111111111', 'Isolated Staff', 'staff@example.invalid', 'staff', 'active'),
 ('22222222-2222-4222-8222-222222222222', 'Isolated Recipient', 'recipient@example.invalid', 'user', 'active'),
 ('33333333-3333-4333-8333-333333333333', 'Isolated Suspended Staff', 'suspended@example.invalid', 'staff', 'suspended');
SQL
compose exec -T --index 1 gateway node <<'JS'
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
(async () => {
  const actor = '11111111-1111-4111-8111-111111111111';
  const target = '22222222-2222-4222-8222-222222222222';
  const token = jwt.sign({sub:actor,rol:'staff',type:'access'},process.env.JWT_SECRET,{expiresIn:300});
  const ordinary = jwt.sign({sub:target,rol:'user',type:'access'},process.env.JWT_SECRET,{expiresIn:300});
  const base = 'http://127.0.0.1:3000';
  const headers = {Authorization:'Bearer '+token};
  for (const id of [target,'33333333-3333-4333-8333-333333333333']) {
    const path = '/billing/staff/users/'+id+'/wallet';
    assert.equal((await fetch(base+path)).status,401);
    assert.equal((await fetch(base+path,{headers:{Authorization:'Bearer '+ordinary,'x-user-role':'staff'}})).status,403);
    const r = await fetch(base+path,{headers});
    assert.equal(r.status,200);
    assert.deepEqual((await r.json()).data,{userId:id,balance:'0',version:'0'});
  }
  const internal = 'http://users:8000/internal/billing/users/'+target;
  assert.equal((await fetch(internal,{headers})).status,process.env.INTERNAL_SERVICE_TOKEN ? 401 : 200);
  assert.equal((await fetch(internal,{headers:{...headers,'x-internal-token':'wrong'}})).status,process.env.INTERNAL_SERVICE_TOKEN ? 401 : 200);
  assert.equal((await fetch(internal,{headers:{...headers,'x-internal-token':process.env.INTERNAL_SERVICE_TOKEN}})).status,200);
  assert.equal((await fetch(base+'/internal/billing/users/'+target,{headers})).status,404);
  assert.equal((await fetch('http://billing:4060/billing/staff/users/'+target+'/wallet',{headers:{'x-user-id':actor,'x-user-role':'staff'}})).status,401);
  assert.equal((await fetch(base+'/billing/staff/users/44444444-4444-4444-8444-444444444444/wallet',{headers})).status,404);
  const history = await fetch(base+'/billing/staff/users/'+target+'/wallet/movements',{headers});
  assert.equal(history.status,200);
  assert.deepEqual((await history.json()).data,[]);
  // Invalid DTO exercises real Gateway/limiter/Billing, but never adjusts points.
  for(let i=0;i<5;i++) assert.equal((await fetch(base+'/billing/staff/users/'+target+'/point-adjustments',{
    method:'POST',headers:{...headers,'Content-Type':'application/json','Idempotency-Key':'isolated-invalid-adjustment'},body:'{}'
  })).status,400);
  console.log('PASS: Gateway -> Billing -> Users, independent JWT/service authentication, recipient states, zero writes');
})().catch(() => {console.error('Staff private integration failed');process.exitCode=1});
JS
compose exec -T --index 2 gateway node <<'JS'
const assert = require('node:assert/strict');const jwt=require('jsonwebtoken');
(async()=>{
 const actor='11111111-1111-4111-8111-111111111111';
 const token=jwt.sign({sub:actor,rol:'staff',type:'access'},process.env.JWT_SECRET,{expiresIn:300});
 const r=await fetch('http://127.0.0.1:3000/billing/staff/users/33333333-3333-4333-8333-333333333333/point-adjustments',{
   method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Idempotency-Key':'same-attempt'},body:'{}'
 });
 assert.equal(r.status,429);assert.ok(Number(r.headers.get('retry-after'))>=1);
 assert.equal((await r.json()).code,'STAFF_POINT_ADJUSTMENT_RATE_LIMITED');
 const client=require('redis').createClient({url:process.env.REDIS_URL});await client.connect();
 await client.set('password_revoked:'+actor,String(Math.floor(Date.now()/1000)),{EX:60});await client.quit();
 console.log('PASS: second Gateway process shares quota and can write the common revocation marker');
})().catch(()=>{console.error('Staff distributed quota failed');process.exitCode=1});
JS
compose exec -T --index 1 gateway node <<'JS'
const assert=require('node:assert/strict');const jwt=require('jsonwebtoken');
(async()=>{
const token=jwt.sign({sub:'11111111-1111-4111-8111-111111111111',rol:'staff',type:'access'},process.env.JWT_SECRET,{expiresIn:300});
assert.equal((await fetch('http://127.0.0.1:3000/billing/staff/users/22222222-2222-4222-8222-222222222222/wallet',{headers:{Authorization:'Bearer '+token}})).status,401);
console.log('PASS: revocation is visible across Gateway processes');
})().catch(()=>{console.error('Staff revocation failed');process.exitCode=1});
JS
compose stop redis >/dev/null
compose exec -T --index 1 gateway node <<'JS'
const assert=require('node:assert/strict');const jwt=require('jsonwebtoken');
(async()=>{
const token=jwt.sign({sub:'55555555-5555-4555-8555-555555555555',rol:'staff',type:'access'},process.env.JWT_SECRET,{expiresIn:300});
const headers={Authorization:'Bearer '+token};
const suffix='/billing/staff/users/22222222-2222-4222-8222-222222222222/wallet';
const response=await fetch('http://127.0.0.1:3000'+suffix,{headers});
assert.equal(response.status,503);assert.equal((await response.json()).code,'STAFF_SESSION_VERIFICATION_UNAVAILABLE');
assert.equal((await fetch('http://users:8000/internal/billing/users/22222222-2222-4222-8222-222222222222',{
headers:{...headers,'x-internal-token':process.env.INTERNAL_SERVICE_TOKEN}})).status,503);
assert.equal((await fetch('http://billing:4060/readyz')).status,200);
console.log('PASS: Redis outage rejects staff access independently in Gateway/Users; Billing DB readiness remains healthy');
})().catch(()=>{console.error('Staff fail-closed integration failed');process.exitCode=1});
JS
for table in Wallet LedgerEntry PointPurchase IdempotencyRecord; do
  [ "$(compose exec -T postgres psql -U discordia -d discordia_billing -Atc "SELECT count(*) FROM \"$table\"")" = 0 ]
done
echo 'PASS: no wallet, ledger, purchase or idempotency writes; all databases were temporary'
