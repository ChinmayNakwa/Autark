import { describe, expect, it } from "vitest";
import { configProblems } from "../src/configCheck.js";

const good = {
  PORT: "4021", SPEND_CAP: "0.5", HEDERA_OPERATOR_ID: "0.0.1234", PAYTO_FX_RATES: "0.0.99", PAYMENT_NETWORK: "hedera:testnet",
  PAYMENT_ASSET: "0.0.0", SECRETS_KEY: "a".repeat(64), BUYER_PRIVATE_KEY: `0x${"b".repeat(64)}`, PUBLIC_BASE_URL: "https://api.example.com",
  CFO_MAX_MOVE_HBAR: "5", CFO_APPROVE_ABOVE_HBAR: "2",
};

describe("configProblems", () => {
  it("accepts a sound environment, and an empty one", () => {
    expect(configProblems(good)).toEqual([]);
    expect(configProblems({})).toEqual([]);
  });

  it("flags numbers that would silently become NaN or a negative limit", () => {
    const p = configProblems({ SPEND_CAP: "half", CFO_MAX_MOVE_HBAR: "-1", PORT: "40 21" });
    expect(p).toHaveLength(3);
    expect(p.join(" ")).toMatch(/SPEND_CAP.*"half"/);
  });

  it("flags malformed ids, keys and URLs without echoing secrets", () => {
    const p = configProblems({ HEDERA_OPERATOR_ID: "1234", PAYTO_FX_RATES: "nope", BUYER_PRIVATE_KEY: "0xshort", SECRETS_KEY: "zzz", PUBLIC_BASE_URL: "api.example.com" });
    expect(p).toHaveLength(5);
    expect(p.join(" ")).not.toMatch(/0xshort|zzz/);
  });

  it("flags settings that contradict each other", () => {
    expect(configProblems({ CFO_MAX_MOVE_HBAR: "2", CFO_APPROVE_ABOVE_HBAR: "5" })[0]).toMatch(/APPROVE_ABOVE.*above.*MAX_MOVE/);
    expect(configProblems({ CFO_AUTO: "1" })[0]).toMatch(/CFO_AUTO=1 needs/);
    expect(configProblems({ B2_BUCKET: "b", B2_KEY_ID: "k" })[0]).toMatch(/need.*together/);
    expect(configProblems({ B2_BUCKET: "b", B2_ENDPOINT: "https://x.test", B2_KEY_ID: "k", B2_APP_KEY: "s", DB_PATH: "data/a.db" })[0]).toMatch(/absolute path/);
  });
});
