#!/bin/sh
# Isolated tests only. Never connects to the running Infra/Billing databases.
set -eu
infra_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
test_container="discordia-billing-provision-test-$$-$(date +%s)"
cleanup() { docker rm -f "$test_container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 1' INT TERM
docker run -d --rm --name "$test_container" \
  --tmpfs /var/lib/postgresql/data:rw \
  -e POSTGRES_PASSWORD=isolated_admin -e POSTGRES_USER=discordia \
  postgres:16 >/dev/null
attempt=0
until docker exec "$test_container" pg_isready -h 127.0.0.1 -U discordia >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 60 ] || exit 1
  sleep 1
done
admin() { docker exec -i "$test_container" psql -X -v ON_ERROR_STOP=1 -U discordia -d postgres "$@"; }
provision() {
  docker exec -i -e PGHOST=127.0.0.1 -e PGUSER=discordia -e PGPASSWORD=isolated_admin \
    -e "BILLING_DB_PASSWORD=test'quoted:password" "$test_container" sh -s \
    < "$infra_dir/scripts/provision-billing-db.sh"
}
# Fresh instance, then a repeat with real existing tables and data.
admin -c 'CREATE DATABASE foreign_service' >/dev/null
provision
docker exec -i -e "PGPASSWORD=test'quoted:password" "$test_container" \
  psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -U billing -d discordia_billing \
  -c 'CREATE TABLE billing_sentinel(id int PRIMARY KEY); INSERT INTO billing_sentinel VALUES (92)' >/dev/null
provision
[ "$(admin -Atc 'SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls FROM pg_roles WHERE rolname = '\''billing'\''')" = f ]
[ "$(docker exec "$test_container" psql -U discordia -d discordia_billing -Atc 'SELECT id FROM billing_sentinel')" = 92 ]
[ "$(admin -Atc "SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = 'discordia_billing'")" = billing ]
admin -c 'CREATE ROLE unrelated LOGIN' >/dev/null
[ "$(admin -Atc "SELECT has_database_privilege('unrelated', 'discordia_billing', 'CONNECT')")" = f ]
docker exec "$test_container" psql -U discordia -d foreign_service \
  -c 'CREATE TABLE private_data(id int); INSERT INTO private_data VALUES (1)' >/dev/null
if docker exec -e "PGPASSWORD=test'quoted:password" "$test_container" \
  psql -v ON_ERROR_STOP=1 -h 127.0.0.1 -U billing -d foreign_service \
  -c 'SELECT * FROM private_data' >/dev/null 2>&1; then
  echo 'FAIL: Billing can read foreign tables'; exit 1
fi
# Never silently adopt a pre-existing foreign-owned database.
admin -c 'ALTER DATABASE discordia_billing OWNER TO discordia' >/dev/null
if provision >/dev/null 2>&1; then echo 'FAIL: foreign ownership accepted'; exit 1; fi
admin -c 'ALTER DATABASE discordia_billing OWNER TO billing; ALTER ROLE billing CREATEDB' >/dev/null
if provision >/dev/null 2>&1; then echo 'FAIL: privileged role accepted'; exit 1; fi
echo 'PASS: fresh/repeated provisioning, preserved data, ownership, restricted role, cross-service denial and unsafe-state rejection'
