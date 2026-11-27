import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const temporary = mkdtempSync(join(tmpdir(), "billing-startup-"));
writeFileSync(
  join(temporary, "node"),
  `#!${process.execPath}
console.log(JSON.stringify({points:process.env.MERCADOPAGO_POINTS_ACCESS_TOKEN ?? null,premium:process.env.MERCADOPAGO_ACCESS_TOKEN,checkout:process.env.POINTS_CHECKOUT_ENABLED,cli:process.env.POINTS_CLI_ALLOW_WRITES ?? null,ttl:process.env.POINTS_INTENT_TTL_MINUTES ?? null}));`,
  { mode: 0o700 },
);
test.after(() => rmSync(temporary, { recursive: true, force: true }));
const base = {
  PATH: temporary,
  MERCADOPAGO_ACCESS_TOKEN: "fake-premium",
  MERCADOPAGO_POINTS_ACCESS_TOKEN: "fake-points",
  POINTS_CHECKOUT_ENABLED: "true",
  POINTS_INTENT_TTL_MINUTES: "invalid",
  POINTS_CLI_ALLOW_WRITES: "true",
};
const run = (extra = {}) =>
  spawnSync(
    "/bin/sh",
    [new URL("../scripts/start-billing.sh", import.meta.url).pathname],
    { env: { ...base, ...extra }, encoding: "utf8" },
  );
test("disabled Points strip dormant invalid config and CLI permission without affecting Premium", () => {
  const r = run({ BILLING_POINTS_ENABLED: "false" });
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout), {
    points: null,
    premium: "fake-premium",
    checkout: "false",
    cli: null,
    ttl: null,
  });
});
test("enabled Points require complete configuration before launching Billing", () => {
  const missing = run({ BILLING_POINTS_ENABLED: "true" });
  assert.notEqual(missing.status, 0);
  assert.doesNotMatch(missing.stderr, /fake-points|fake-premium/);
  const complete = run({
    BILLING_POINTS_ENABLED: "true",
    MERCADOPAGO_POINTS_BACK_URL: "https://example.invalid",
    MERCADOPAGO_POINTS_COLLECTOR_ID: "123",
    MERCADOPAGO_POINTS_APPLICATION_ID: "456",
    MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET: "fake-secret",
    MERCADOPAGO_POINTS_LIVE_MODE: "false",
    POINTS_INTENT_TTL_MINUTES: "30",
  });
  assert.equal(complete.status, 0);
  assert.deepEqual(JSON.parse(complete.stdout), {
    points: "fake-points",
    premium: "fake-premium",
    checkout: "true",
    cli: null,
    ttl: "30",
  });
  assert.notEqual(run({ BILLING_POINTS_ENABLED: "typo" }).status, 0);
});

test("staff adjustments require private Users and JWT, with an optional internal token", () => {
  const valid = {
    BILLING_STAFF_POINTS_ENABLED: "true",
    BILLING_POINTS_ENABLED: "false",
    JWT_SECRET: "isolated_jwt_secret_at_least_32_characters",
    INTERNAL_SERVICE_TOKEN: "isolated_internal_secret_at_least_32_characters",
    USERS_SERVICE_URL: "http://users:8000",
  };
  const ok = run(valid);
  assert.equal(ok.status, 0);
  assert.equal(JSON.parse(ok.stdout).premium, "fake-premium");
  assert.equal(JSON.parse(ok.stdout).cli, null);
  assert.equal(run({ ...valid, INTERNAL_SERVICE_TOKEN: "" }).status, 0);
  const withoutToken = { ...valid };
  delete withoutToken.INTERNAL_SERVICE_TOKEN;
  assert.equal(run(withoutToken).status, 0);
  assert.equal(run({ ...valid, JWT_SECRET: "legacy-test-key" }).status, 0);
  const withoutJwt = { ...valid };
  delete withoutJwt.JWT_SECRET;
  assert.notEqual(run(withoutJwt).status, 0);
  for (const invalid of [
    { JWT_SECRET: "" },
    { INTERNAL_SERVICE_TOKEN: "short" }, { INTERNAL_SERVICE_TOKEN: " ".repeat(32) },
    { USERS_SERVICE_URL: "https://example.invalid" },
    { BILLING_STAFF_POINTS_ENABLED: "typo" },
  ]) {
    const result = run({ ...valid, ...invalid });
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, "");
    assert.doesNotMatch(result.stderr, /isolated_jwt_secret|isolated_internal_secret|fake-premium/);
  }
  assert.equal(run({ BILLING_STAFF_POINTS_ENABLED: "false", JWT_SECRET: "short" }).status, 0);
});
