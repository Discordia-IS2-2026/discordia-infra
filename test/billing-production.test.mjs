import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { writeFixture } from "./billing-production-fixture.mjs";

const infra = new URL("../", import.meta.url);
const temporary = mkdtempSync(join(tmpdir(), "discordia-billing-config-"));
const fixture = join(temporary, "fixture.env");
writeFixture(fixture);
const baseArgs = [
  "compose",
  "--env-file",
  fixture,
  "-f",
  "docker-compose.prod.yml",
  "-f",
  "test/billing-prod-compose.yml",
];
// Drop parent Compose/Billing overrides; use only fake values from the fixture.
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) =>
      !/^(BILLING_|POSTGRES_|COMPOSE_|GIT_SHA_|STAFF_POINT_ADJUSTMENT_|INTERNAL_SERVICE_TOKEN$|JWT_SECRET$|TOTP_ENCRYPTION_KEY$)/.test(
        key,
      ),
  ),
);
const config = JSON.parse(
  execFileSync(
    "docker",
    [...baseArgs, "--profile", "*", "config", "--format", "json"],
    {
      cwd: infra,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  ),
);
test.after(() => rmSync(temporary, { recursive: true, force: true }));

test("Messaging checks Premium through private Billing without a startup availability dependency", () => {
  const { messaging, billing, gateway, media } = config.services;
  assert.equal(messaging.environment.BILLING_SERVICE_URL, "http://billing:4060");
  assert.equal(messaging.environment.BILLING_TIMEOUT_MS, "2000");
  assert.ok(messaging.environment.INTERNAL_SERVICE_TOKEN);
  for (const service of [billing, gateway, media]) {
    assert.equal(service.environment.INTERNAL_SERVICE_TOKEN, messaging.environment.INTERNAL_SERVICE_TOKEN);
  }
  assert.equal(messaging.depends_on.billing, undefined);
});

test("Billing reuses the shared PostgreSQL and orders provisioning, migration/seed and runtime", () => {
  const { services: s } = config;
  assert.equal(s["billing-db"].image, s.postgres.image);
  assert.equal(s["billing-db"].environment.PGHOST, "postgres");
  assert.equal(
    s["billing-db"].depends_on.postgres.condition,
    "service_healthy",
  );
  assert.equal(
    s["billing-migrate"].depends_on["billing-db"].condition,
    "service_completed_successfully",
  );
  assert.equal(
    s.billing.depends_on["billing-migrate"].condition,
    "service_completed_successfully",
  );
  assert.equal(s["billing-migrate"].build.target, "migrations");
  assert.equal(s.billing.build.target, "runtime");
  const url = new URL(s.billing.environment.DATABASE_URL);
  assert.equal(url.hostname, "postgres");
  assert.equal(url.username, "billing");
  assert.equal(url.pathname, "/discordia_billing");
  assert.equal(s["billing-migrate"].environment.DATABASE_URL, url.toString());
  assert.equal(
    s.billing.build.labels["org.opencontainers.image.revision"],
    "unknown",
  );
  assert.ok(s.billing.healthcheck.test.join(" ").includes("/readyz"));
  assert.ok(
    s.billing.healthcheck.test
      .join(" ")
      .includes("4061/billing/webhooks/mercadopago"),
  );
});

test("only the exact webhook bypasses Gateway and no Billing/PostgreSQL port is published", () => {
  const { services: s } = config;
  for (const name of ["billing", "billing-db", "billing-migrate", "postgres"])
    assert.equal(s[name].ports?.length ?? 0, 0);
  assert.equal(
    s.gateway.environment.BILLING_SERVICE_URL,
    "http://billing:4060",
  );
  assert.equal(s.billing.environment.MERCADOPAGO_NOTIFICATIONS_MODE, "webhook");
  assert.equal(s.billing.environment.POSTGRES_PASSWORD, undefined);
  assert.equal(
    s["billing-migrate"].environment.MERCADOPAGO_ACCESS_TOKEN,
    undefined,
  );
  // Billing is not a startup dependency of the rest of the public API.
  assert.equal(s.caddy.depends_on.billing, undefined);
  assert.equal(s.gateway.depends_on.billing, undefined);
  // Assert against the real production Caddyfile, not a test route copy.
  const caddy = readFileSync(new URL("../Caddyfile", import.meta.url), "utf8");
  assert.match(
    caddy,
    /handle \/billing\/webhooks\/mercadopago \{\s*reverse_proxy billing:4061\s*\}/,
  );
  assert.doesNotMatch(
    caddy,
    /billing:4060|handle_path \/billing|\/billing\/webhooks\/mercadopago\*/,
  );
  assert.match(caddy, /handle \{\s*reverse_proxy gateway:3000/);
  assert.match(
    caddy,
    /handle \/billing\/webhooks\/mercadopago\/points \{\s*reverse_proxy billing:4061\s*\}/,
  );
});

test("Points use independent credentials, the same DB and shared Redis quota, never CLI writes", () => {
  const s = config.services;
  const e = s.billing.environment;
  assert.equal(e.BILLING_POINTS_ENABLED, "true");
  assert.equal(e.POINTS_CHECKOUT_ENABLED, "true");
  assert.equal(e.POINTS_INTENT_TTL_MINUTES, "30");
  assert.notEqual(
    e.MERCADOPAGO_POINTS_ACCESS_TOKEN,
    e.MERCADOPAGO_ACCESS_TOKEN,
  );
  assert.notEqual(
    e.MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET,
    e.MERCADOPAGO_NOTIFICATIONS_SECRET,
  );
  assert.equal(e.MERCADOPAGO_POINTS_LIVE_MODE, "false");
  assert.equal(e.POINTS_CLI_ALLOW_WRITES, undefined);
  assert.equal(s.gateway.environment.REDIS_URL, "redis://redis:6379");
  assert.equal(
    s.gateway.environment.POINT_PURCHASE_RATE_LIMIT_MAX_ATTEMPTS,
    "5",
  );
  assert.equal(
    s.gateway.environment.POINT_PURCHASE_RATE_LIMIT_WINDOW_SECONDS,
    "60",
  );
  assert.equal(s.gateway.depends_on.redis.condition, "service_healthy");
  assert.deepEqual(s.billing.entrypoint, ["sh", "/start-billing.sh"]);
  assert.equal(
    Object.keys(s).filter((name) => name.includes("postgres")).length,
    1,
  );
});

test("deploy validates enabled Points configuration but ignores disabled partial settings", () => {
  const command =
    'source scripts/deploy.sh; ENV_FILE="$1"; check_billing_configuration';
  for (const override of [
    { BILLING_MERCADOPAGO_POINTS_APPLICATION_ID: "" },
    { BILLING_MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET: "a".repeat(64) },
    { BILLING_MERCADOPAGO_POINTS_ACCESS_TOKEN: "FAKE_NOT_A_PROVIDER_TOKEN" },
    { BILLING_MERCADOPAGO_POINTS_BACK_URL: "http://example.invalid" },
    { BILLING_MERCADOPAGO_POINTS_LIVE_MODE: "" },
    { POINTS_CLI_ALLOW_WRITES: "true" },
  ])
    assert.throws(() =>
      execFileSync("bash", ["-c", command, "test", fixture], {
        cwd: infra,
        env: { ...env, ...override },
        stdio: "pipe",
      }),
    );
  execFileSync("bash", ["-c", command, "test", fixture], {
    cwd: infra,
    env: {
      ...env,
      BILLING_POINTS_ENABLED: "false",
      BILLING_MERCADOPAGO_POINTS_APPLICATION_ID: "bad",
    },
    stdio: "pipe",
  });
});

test("missing production secrets fail Compose validation, not a degraded unauthenticated start", () => {
  for (const variable of [
    "BILLING_DB_PASSWORD",
    "BILLING_DATABASE_URL",
    "BILLING_MERCADOPAGO_ACCESS_TOKEN",
    "BILLING_MERCADOPAGO_NOTIFICATIONS_SECRET",
    "BILLING_MERCADOPAGO_COLLECTOR_ID",
    "BILLING_MERCADOPAGO_BACK_URL",
    "BILLING_MERCADOPAGO_LIVE_MODE",
    "MUSIC_BOT_EMAIL",
    "MUSIC_BOT_PASSWORD",
  ]) {
    assert.throws(() =>
      execFileSync("docker", [...baseArgs, "config", "--quiet"], {
        cwd: infra,
        env: { ...env, [variable]: "" },
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  }
});

test("deployment tracks both Billing image revisions and reloads Caddy after health checks", () => {
  const manifest = readFileSync(
    new URL("../deploy/branches.conf", import.meta.url),
    "utf8",
  );
  assert.match(
    manifest,
    /^discordia-billing\s+dev\s+billing-migrate billing$/m,
  );
  const script = readFileSync(
    new URL("../scripts/deploy.sh", import.meta.url),
    "utf8",
  );
  assert.ok(
    script.indexOf("  wait_healthy\n") <
      script.indexOf("  compose exec -T caddy caddy validate"),
  );
  assert.ok(
    script.indexOf("caddy caddy validate") <
      script.indexOf("caddy caddy reload"),
  );
  execFileSync("bash", ["-n", "scripts/deploy.sh"], { cwd: infra });
});

test("artifact preflight allows Premium alone but rejects enabled Points without a compatible Gateway", () => {
  // Never depend on the branch or secrets of sibling repositories for this test.
  const root = join(temporary, "repositories");
  const files = {
    "discordia-billing/Dockerfile": "FROM node:24-alpine AS migrations\n",
    "discordia-billing/src/seed.ts": "// fixture\n",
    "discordia-billing/src/bootstrap.ts": "seedPointPackages\n",
    "discordia-billing/src/modules/points/payments.service.ts": "// fixture\n",
    "discordia-billing/src/modules/points/public.controller.ts": "// fixture\n",
    "discordia-billing/src/modules/points/seed.ts": "points-max\n",
    "discordia-gateway/src/config.ts": "BILLING_SERVICE_URL\n",
    "discordia-gateway/src/app.ts": "billingProxy\n",
  };
  mkdirSync(join(root, "discordia-billing/prisma/migrations"), {
    recursive: true,
  });
  for (const [path, content] of Object.entries(files)) {
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, content);
  }
  const run = (enabled) =>
    execFileSync(
      "bash",
      [
        "-c",
        'source scripts/deploy.sh; ROOT_DIR="$1"; ENV_FILE="$2"; check_billing_artifacts',
        "test",
        root,
        fixture,
      ],
      {
        cwd: infra,
        env: { ...env, BILLING_POINTS_ENABLED: enabled, BILLING_STAFF_POINTS_ENABLED: "false" },
        stdio: "pipe",
      },
    );
  assert.doesNotThrow(() => run("false"));
  assert.throws(() => run("true"), /rate limiting de Puntos/);
  writeFileSync(
    join(root, "discordia-gateway/src/app.ts"),
    "billingProxy\nbilling-point-purchases\n",
  );
  writeFileSync(
    join(root, "discordia-gateway/src/pointPurchaseRateLimit.config.ts"),
    "// fixture\n",
  );
  assert.doesNotThrow(() => run("true"));
});

test("production example keeps unconfigured Points disabled and returns checkout to Web", () => {
  const example = readFileSync(
    new URL("../.env.prod.example", import.meta.url),
    "utf8",
  );
  assert.match(example, /^BILLING_POINTS_ENABLED=false$/m);
  assert.match(example, /^BILLING_POINTS_CHECKOUT_ENABLED=false$/m);
  assert.match(
    example,
    /^BILLING_MERCADOPAGO_POINTS_BACK_URL=https:\/\/[^\s]+\/points\/return$/m,
  );
});

test("deploy rejects an administrative or foreign Billing database URL before provisioning", () => {
  const command =
    'source scripts/deploy.sh; ENV_FILE="$1"; check_billing_configuration';
  execFileSync("bash", ["-c", command, "test", fixture], {
    cwd: infra,
    env,
    stdio: "pipe",
  });
  for (const url of [
    "postgresql://discordia:password@postgres:5432/discordia_billing",
    "postgresql://billing:password@postgres:5432/discordia_servers",
    "postgresql://billing:password@external:5432/discordia_billing",
  ]) {
    assert.throws(() =>
      execFileSync("bash", ["-c", command, "test", fixture], {
        cwd: infra,
        env: { ...env, BILLING_DATABASE_URL: url },
        stdio: "pipe",
      }),
    );
  }
});
