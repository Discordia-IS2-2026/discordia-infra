#!/bin/sh
# One-shot administrative provisioning; never passed to the Billing runtime.
# Works with both new and already initialized PostgreSQL volumes.
set -eu
: "${BILLING_DB_PASSWORD:?BILLING_DB_PASSWORD is required}"
export BILLING_DB_USER=billing BILLING_DB_NAME=discordia_billing

psql -X -v ON_ERROR_STOP=1 --dbname=postgres <<'SQL'
\getenv billing_user BILLING_DB_USER
\getenv billing_password BILLING_DB_PASSWORD
\getenv billing_database BILLING_DB_NAME
SELECT pg_advisory_lock(hashtext('discordia.billing.provision'));
-- Do not silently take over an existing administrative role or foreign database.
SELECT NOT EXISTS (
  SELECT FROM pg_roles WHERE rolname = :'billing_user'
  AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR NOT rolcanlogin
       OR EXISTS (SELECT FROM pg_auth_members WHERE member = pg_roles.oid))
) AS safe_role \gset
\if :safe_role
\else
  DO $$ BEGIN RAISE EXCEPTION 'Refusing to use an existing privileged/non-login Billing role'; END $$;
\endif
SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'billing_user', :'billing_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'billing_user') \gexec
SELECT NOT EXISTS (
  SELECT FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
  WHERE d.datname = :'billing_database' AND r.rolname <> :'billing_user'
) AS safe_database \gset
\if :safe_database
\else
  DO $$ BEGIN RAISE EXCEPTION 'Refusing to take ownership of an existing non-Billing database'; END $$;
\endif
SELECT format('CREATE DATABASE %I OWNER %I', :'billing_database', :'billing_user')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'billing_database') \gexec
REVOKE ALL ON DATABASE :"billing_database" FROM PUBLIC;
SQL

psql -X -v ON_ERROR_STOP=1 --dbname=discordia_billing <<'SQL'
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO billing;
SQL
# Existing passwords are deliberately NOT rotated on every deployment.
# Check the configured runtime credential without applying migrations or writes.
PGUSER=billing PGPASSWORD="$BILLING_DB_PASSWORD" psql -X -v ON_ERROR_STOP=1 \
  --dbname=discordia_billing -c 'SELECT 1' >/dev/null
echo 'Billing database and restricted role are ready (existing data preserved)'
