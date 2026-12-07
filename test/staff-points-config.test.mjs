import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import test from "node:test";
import { writeFixture } from "./billing-production-fixture.mjs";

const infra = new URL("../", import.meta.url);
const temp = mkdtempSync(join(tmpdir(), "discordia-staff-config-"));
const fixture = join(temp, "fixture.env");
writeFixture(fixture);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(BILLING_|POSTGRES_|COMPOSE_|GIT_SHA_|STAFF_POINT_ADJUSTMENT_|INTERNAL_SERVICE_TOKEN$|JWT_SECRET$|TOTP_ENCRYPTION_KEY$|LOCAL_)/.test(key)));
test.after(() => rmSync(temp, { recursive: true, force: true }));
const render = (file, extra = {}) => JSON.parse(execFileSync("docker", [
  "compose", "--env-file", fixture, "-f", file,
  ...(file.includes("prod") ? ["-f", "test/billing-prod-compose.yml"] : []),
  "--profile", "*", "config", "--format", "json",
], { cwd: infra, env: { ...env, ...extra }, encoding: "utf8", stdio: "pipe" }));

for (const file of ["docker-compose.yml", "docker-compose.prod.yml"]) {
  test(`${file}: staff can be enabled without activating the global internal token`, () => {
    const { services: s } = render(file, { INTERNAL_SERVICE_TOKEN: "" });
    assert.equal(s.billing.environment.BILLING_STAFF_POINTS_ENABLED, "true");
    for (const name of ["billing", "users", "gateway", "servers", "messaging"]) {
      assert.equal(s[name].environment.INTERNAL_SERVICE_TOKEN, "");
    }
    assert.ok(s.billing.environment.JWT_SECRET.length > 0);
    assert.equal(s.billing.environment.USERS_SERVICE_URL, "http://users:8000");
  });
  test(`${file}: staff shares secrets/JWT and Redis, preserves DB and private topology`, () => {
    const { services: s } = render(file, { LOCAL_BIND_ADDRESS: "0.0.0.0", POINTS_CLI_ALLOW_WRITES: "true" });
    const b = s.billing.environment;
    assert.equal(b.BILLING_STAFF_POINTS_ENABLED, "true");
    assert.equal(b.USERS_SERVICE_URL, "http://users:8000");
    assert.equal(b.STAFF_POINTS_MAX_ABSOLUTE_DELTA, "50000");
    assert.equal(b.STAFF_POINTS_USERS_TIMEOUT_MS, "3000");
    assert.ok(b.INTERNAL_SERVICE_TOKEN.length >= 32);
    assert.equal(b.INTERNAL_SERVICE_TOKEN, s.users.environment.INTERNAL_SERVICE_TOKEN);
    assert.equal(b.JWT_SECRET, s.users.environment.JWT_SECRET);
    assert.equal(b.JWT_SECRET, s.gateway.environment.JWT_SECRET);
    assert.equal(s.users.environment.JWT_ALGORITHM, "HS256");
    assert.equal(s.users.environment.REDIS_URL, "redis://redis:6379");
    assert.equal(s.gateway.environment.REDIS_URL, s.users.environment.REDIS_URL);
    assert.equal(s.gateway.environment.STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS, "5");
    assert.equal(s.gateway.environment.STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS, "60");
    assert.equal(s.gateway.environment.BILLING_SERVICE_URL, "http://billing:4060");
    assert.equal(b.DATABASE_URL, s["billing-migrate"].environment.DATABASE_URL);
    assert.equal(new URL(b.DATABASE_URL).pathname, "/discordia_billing");
    assert.equal(s["billing-migrate"].environment.INTERNAL_SERVICE_TOKEN, undefined);
    assert.equal(b.POINTS_CLI_ALLOW_WRITES, undefined);
    assert.equal(s.billing.depends_on["billing-migrate"].condition, "service_completed_successfully");
    // Users and Billing share one network; Users is never published beyond loopback.
    assert.deepEqual(Object.keys(s.billing.networks), Object.keys(s.users.networks));
    for (const port of s.users.ports ?? []) assert.equal(port.host_ip, "127.0.0.1");
    for (const port of s.billing.ports ?? []) {
      assert.equal(port.host_ip, "127.0.0.1");
      assert.equal(port.target, 4061);
    }
    assert.equal(s.gateway.depends_on.redis.condition, "service_healthy");
    assert.equal(s.users.depends_on.redis.condition, "service_healthy");
    assert.equal(Object.keys(s).filter(k => k.includes("postgres")).length, 1);
  });
}

test("staff limits are independently configurable and flags can be disabled without disabling Points", () => {
  const s = render("docker-compose.prod.yml", {
    BILLING_STAFF_POINTS_ENABLED: "false", BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA: "1000",
    BILLING_STAFF_POINTS_USERS_TIMEOUT_MS: "2500", STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS: "8",
    STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS: "120",
  }).services;
  assert.equal(s.billing.environment.BILLING_STAFF_POINTS_ENABLED, "false");
  assert.equal(s.billing.environment.BILLING_POINTS_ENABLED, "true");
  assert.equal(s.billing.environment.STAFF_POINTS_MAX_ABSOLUTE_DELTA, "1000");
  assert.equal(s.billing.environment.STAFF_POINTS_USERS_TIMEOUT_MS, "2500");
  assert.equal(s.gateway.environment.STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS, "8");
  assert.equal(s.gateway.environment.STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS, "120");
});

test("production preflight rejects invalid staff configuration without revealing values", () => {
  const check = extra => execFileSync("bash", ["-c",
    'source scripts/deploy.sh; ENV_FILE="$1"; check_billing_configuration', "test", fixture,
  ], { cwd: infra, env: { ...env, ...extra }, stdio: "pipe" });
  assert.doesNotThrow(() => check({}));
  assert.doesNotThrow(() => check({ INTERNAL_SERVICE_TOKEN: "" }));
  assert.doesNotThrow(() => check({ JWT_SECRET: "legacy-test-key" }));
  for (const extra of [
    { INTERNAL_SERVICE_TOKEN: "private_short_secret" }, { INTERNAL_SERVICE_TOKEN: " ".repeat(32) },
    { JWT_SECRET: "" }, { BILLING_STAFF_POINTS_ENABLED: "yes" },
    { BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA: "0" }, { BILLING_STAFF_POINTS_MAX_ABSOLUTE_DELTA: "2147483648" },
    { BILLING_STAFF_POINTS_USERS_TIMEOUT_MS: "10001" },
    { STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS: "0" },
    { STAFF_POINT_ADJUSTMENT_RATE_LIMIT_MAX_ATTEMPTS: "10001" },
    { STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS: "86401" },
    { STAFF_POINT_ADJUSTMENT_RATE_LIMIT_WINDOW_SECONDS: "01" },
    { POINTS_CLI_ALLOW_WRITES: "true" },
  ]) {
    assert.throws(() => check(extra), error => {
      assert.doesNotMatch(String(error.stderr), /private_short_secret/);
      return true;
    });
  }
  assert.doesNotThrow(() => check({ BILLING_STAFF_POINTS_ENABLED: "false", INTERNAL_SERVICE_TOKEN: "", JWT_SECRET: "short" }));
});

test("preflight rejects missing staff artifacts in any of Billing, Users or Gateway", () => {
  const root = join(temp, "repositories");
  const files = {
    "discordia-billing/Dockerfile": "FROM node:24-alpine AS migrations\n",
    "discordia-billing/src/seed.ts": "// fixture\n",
    "discordia-billing/src/bootstrap.ts": "staffPoints\n",
    "discordia-billing/src/modules/staff-points/staff-points.controller.ts": "// fixture\n",
    "discordia-gateway/src/config.ts": "BILLING_SERVICE_URL\n",
    "discordia-gateway/src/app.ts": "billingProxy\nbillingStaffRouter\n",
    "discordia-gateway/src/routes/billingStaff.ts": "// fixture\n",
    "discordia-gateway/src/middleware/staffSession.ts": "// fixture\n",
    "discordia-gateway/src/staffPointAdjustmentRateLimit.config.ts": "// fixture\n",
    "discordia-users/app/api/internal_billing.py": "# fixture\n",
    "discordia-users/app/main.py": "app.include_router(router_internal_billing)\n",
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  mkdirSync(join(root, "discordia-billing/prisma/migrations"), { recursive: true });
  const run = () => execFileSync("bash", ["-c",
    'source scripts/deploy.sh; ROOT_DIR="$1"; ENV_FILE="$2"; check_billing_artifacts', "test", root, fixture,
  ], { cwd: infra, env: { ...env, BILLING_POINTS_ENABLED: "false" }, stdio: "pipe" });
  assert.doesNotThrow(run);
  for (const name of [
    "discordia-users/app/api/internal_billing.py",
    "discordia-gateway/src/middleware/staffSession.ts",
    "discordia-billing/src/modules/staff-points/staff-points.controller.ts",
  ]) {
    rmSync(join(root, name));
    assert.throws(run, /seguridad de ajustes staff/);
    writeFileSync(join(root, name), files[name]);
  }
});

test("Caddy only bypasses Gateway for existing signed webhooks and explicitly denies internal routes", () => {
  const caddy = readFileSync(new URL("../Caddyfile", import.meta.url), "utf8");
  assert.match(caddy, /handle \/internal\/\* \{\s*respond 404\s*\}/);
  assert.doesNotMatch(caddy, /users:8000|billing:4060|handle_path \/billing/);
  assert.match(caddy, /handle \{\s*reverse_proxy gateway:3000/);
  assert.match(caddy, /handle \/billing\/webhooks\/mercadopago \{\s*reverse_proxy billing:4061/);
  assert.match(caddy, /handle \/billing\/webhooks\/mercadopago\/points \{\s*reverse_proxy billing:4061/);
});
