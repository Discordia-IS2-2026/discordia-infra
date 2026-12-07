import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

// Only example data is read; never .env, the standalone Billing DB, or credentials.
export function writeFixture(destination) {
  const overrides = {
    COMPOSE_PROFILES: "",
    POSTGRES_USER: "discordia",
    POSTGRES_PASSWORD: "isolated_admin",
    BILLING_DB_PASSWORD: "isolated_billing",
    BILLING_MERCADOPAGO_ACCESS_TOKEN: "FAKE_NOT_A_PROVIDER_TOKEN",
    BILLING_MERCADOPAGO_NOTIFICATIONS_SECRET: "a".repeat(64),
    BILLING_MERCADOPAGO_COLLECTOR_ID: "123456789",
    BILLING_MERCADOPAGO_LIVE_MODE: "false",
    BILLING_MERCADOPAGO_BACK_URL: "https://example.invalid/premium/success",
    BILLING_POINTS_ENABLED: "true",
    BILLING_POINTS_CHECKOUT_ENABLED: "true",
    BILLING_MERCADOPAGO_POINTS_ACCESS_TOKEN: "FAKE_DISTINCT_POINTS_TOKEN",
    BILLING_MERCADOPAGO_POINTS_BACK_URL:
      "https://example.invalid/points/return",
    BILLING_MERCADOPAGO_POINTS_COLLECTOR_ID: "123456789",
    BILLING_MERCADOPAGO_POINTS_APPLICATION_ID: "987654321",
    BILLING_MERCADOPAGO_POINTS_NOTIFICATIONS_SECRET: "b".repeat(64),
    BILLING_MERCADOPAGO_POINTS_LIVE_MODE: "false",
    API_DOMAIN: "http://api.billing.test",
    WS_DOMAIN: "http://ws.billing.test",
    NOTIF_DOMAIN: "http://notif.billing.test",
    TOTP_ENCRYPTION_KEY: "RLu6qLfNtcHaFHBcDAyXLtk0hkqRERefUa9UBPtxmrM=",
    JWT_SECRET: "isolated_jwt_not_a_real_secret_at_least_32_chars",
    INTERNAL_SERVICE_TOKEN: "isolated_internal_token_at_least_32_characters",
    BILLING_STAFF_POINTS_ENABLED: "true",
    MUSIC_BOT_EMAIL: "musicbot@example.invalid",
    MUSIC_BOT_PASSWORD: "IsolatedTest123",
  };
  const example = readFileSync(
    new URL("../.env.prod.example", import.meta.url),
    "utf8",
  );
  const entries = example.split(/\r?\n/).flatMap((line) => {
    const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) return [];
    const [, key, fallback] = match;
    const value =
      overrides[key] ?? fallback.replaceAll("CHANGE_ME", "isolated_test_only");
    return [`${key}=${JSON.stringify(value)}`];
  });
  writeFileSync(destination, `${entries.join("\n")}\n`, { mode: 0o600 });
  return Object.keys(overrides);
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (!process.argv[2])
    throw new Error("Expected a temporary fixture destination");
  writeFixture(process.argv[2]);
}
