import { defineConfig } from "vitest/config";

// Unit tests never touch the network or the real database: each test file gets its own in-memory SQLite.
// The payment settings are fixed here so money maths (6-decimal units) is the same on every machine.
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    env: {
      DB_PATH: ":memory:",
      ADMIN_TOKEN: "test-admin-token",
      BUYER_PRIVATE_KEY: "",
      SPEND_CAP: "0.5",
      SPEND_CAP_WINDOW_MIN: "60",
      PAYMENT_NETWORK: "hedera:testnet",
      PAYMENT_ASSET: "0.0.429274",
      PAYMENT_ASSET_DECIMALS: "6",
      LLM_BASE_URL: "http://llm.test",
      LLM_API_KEY: "",
    },
    testTimeout: 15_000,
  },
});
