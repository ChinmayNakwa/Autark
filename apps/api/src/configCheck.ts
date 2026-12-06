/**
 * Checks every setting the server reads from the environment, once, at startup. A typo in a limit or an id used to turn
 * into a silent 0, NaN or empty string (a spend cap of 0, a payee that is never matched); now the process refuses to start
 * and lists everything that is wrong in one go. Pure: takes the environment, returns the problems.
 */
type Env = Record<string, string | undefined>;

/** Plain numbers, zero or more. */
const NUMBERS = [
  "PORT", "API_PORT", "MAX_PRICE", "SPEND_CAP", "SPEND_CAP_USDC", "SPEND_CAP_WINDOW_MIN", "REPUTATION_HALF_LIFE_HOURS",
  "REPUTATION_NEW_ATTEMPTS", "SELLER_BASE_PORT", "SELLER_FLOOR", "PRUNE_AFTER_MIN", "SPAWN_AFTER_JOBS", "SPAWN_SEED",
  "SPAWN_RESERVE", "SPAWN_MAX", "PROPOSAL_TTL_HOURS", "GOVERNANCE_INTERVAL_SEC", "ENS_WATCH_INTERVAL_SEC",
  "PAYMENT_ASSET_DECIMALS", "SIGN_IN_CHAIN_ID", "CFO_INTERVAL_MIN", "CFO_MAX_MOVE_HBAR", "CFO_APPROVE_ABOVE_HBAR",
  "CFO_GAS_RESERVE_HBAR", "CFO_MIN_RUNWAY_HOURS", "CFO_TARGET_RUNWAY_HOURS", "CFO_COOLDOWN_MIN", "CFO_MAX_PRICE_DEVIATION_PCT",
  "CFO_MAX_POOL_GAP_PCT", "CFO_MAX_JUMP_PCT", "CFO_MIN_TOP_UP_HBAR", "CFO_MIN_STAKE_HBAR", "CFO_GAS_PER_CALL_HBAR",
] as const;

const ACCOUNT_IDS = ["HEDERA_OPERATOR_ID", "BUYER_ACCOUNT_ID", "CFO_ACCOUNT_ID", "TRAVEL_BRIEF_ACCOUNT_ID", "BRIEF_ACCOUNT_ID"] as const;
/** Keys the code reads as "0x" + 64 hex. */
const EVM_KEYS = ["BUYER_PRIVATE_KEY", "TRAVEL_BRIEF_KEY", "ENS_ADMIN_KEY", "WARDEN_BROADCASTER_KEY", "WARDEN_AGENT_KEY"] as const;
const URLS = ["PUBLIC_BASE_URL", "ENS_ENDPOINT_BASE", "FACILITATOR_URL", "SEPOLIA_RPC", "LLM_BASE_URL", "HEDERA_MIRROR_URL", "HEDERA_JSON_RPC"] as const;
const FLAGS_01 = ["ENS_SYNC", "ENS_WATCH", "CFO_AUTO", "GOVERNANCE_LOOP"] as const;

const ACCOUNT_ID = /^0\.0\.\d+$/;
const PAYEE = /^(0\.0\.\d+|0x[0-9a-fA-F]{40})$/;
const EVM_KEY = /^0x[0-9a-fA-F]{64}$/;

export function configProblems(env: Env = process.env): string[] {
  const problems: string[] = [];
  const get = (k: string) => (env[k] ?? "").trim();
  const num = (k: string) => Number(get(k));

  for (const k of NUMBERS) {
    const v = get(k);
    if (v === "") continue;
    if (!Number.isFinite(Number(v)) || Number(v) < 0) problems.push(`${k} must be a number of 0 or more (got "${v}")`);
  }
  for (const k of ACCOUNT_IDS) if (get(k) && !ACCOUNT_ID.test(get(k))) problems.push(`${k} must be a Hedera account id like 0.0.1234 (got "${get(k)}")`);
  for (const k of Object.keys(env).filter((k) => k.startsWith("PAYTO_") && get(k) && !PAYEE.test(get(k))))
    problems.push(`${k} must be a Hedera account id (0.0.1234) or an EVM address (got "${get(k)}")`);
  for (const k of EVM_KEYS) if (get(k) && !EVM_KEY.test(get(k))) problems.push(`${k} must be 0x followed by 64 hex characters (value hidden)`);
  if (get("SECRETS_KEY") && !/^[0-9a-fA-F]{64}$/.test(get("SECRETS_KEY"))) problems.push("SECRETS_KEY must be exactly 64 hex characters (value hidden)");
  for (const k of URLS) if (get(k) && !URL.canParse(get(k))) problems.push(`${k} must be a full URL like https://example.com (got "${get(k)}")`);
  for (const o of get("SITE_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean))
    if (!URL.canParse(o)) problems.push(`SITE_ORIGINS has an entry that is not a URL ("${o}")`);
  for (const k of FLAGS_01) if (get(k) && !["0", "1"].includes(get(k))) problems.push(`${k} must be 0 or 1 (got "${get(k)}")`);
  if (get("PAYMENT_NETWORK") && !/^[a-z0-9-]+:[A-Za-z0-9-]+$/.test(get("PAYMENT_NETWORK"))) problems.push(`PAYMENT_NETWORK must look like hedera:testnet (got "${get("PAYMENT_NETWORK")}")`);
  if (get("PAYMENT_ASSET") && !ACCOUNT_ID.test(get("PAYMENT_ASSET"))) problems.push(`PAYMENT_ASSET must be a token id like 0.0.429274, or 0.0.0 for HBAR (got "${get("PAYMENT_ASSET")}")`);
  if (get("HEDERA_NETWORK") && !["testnet", "mainnet", "previewnet"].includes(get("HEDERA_NETWORK"))) problems.push(`HEDERA_NETWORK must be testnet, mainnet or previewnet (got "${get("HEDERA_NETWORK")}")`);
  if (get("RUN_WORKERS") && !["inline", "off"].includes(get("RUN_WORKERS").toLowerCase())) problems.push(`RUN_WORKERS must be inline or off (got "${get("RUN_WORKERS")}")`);

  // Settings that only make sense together.
  if (get("DB_PATH") && get("DB_PATH") !== ":memory:" && get("B2_BUCKET") && !get("DB_PATH").startsWith("/")) problems.push("DB_PATH must be an absolute path when backups (B2_BUCKET) are on");
  const anyB2 = ["B2_BUCKET", "B2_ENDPOINT", "B2_KEY_ID", "B2_APP_KEY"].filter((k) => get(k));
  if (anyB2.length && anyB2.length < 4) problems.push(`backups need B2_BUCKET, B2_ENDPOINT, B2_KEY_ID and B2_APP_KEY together (only ${anyB2.join(", ")} set)`);
  const bad = (k: string) => get(k) !== "" && !Number.isFinite(num(k));
  if (!bad("CFO_APPROVE_ABOVE_HBAR") && !bad("CFO_MAX_MOVE_HBAR") && get("CFO_APPROVE_ABOVE_HBAR") && get("CFO_MAX_MOVE_HBAR") && num("CFO_APPROVE_ABOVE_HBAR") > num("CFO_MAX_MOVE_HBAR"))
    problems.push("CFO_APPROVE_ABOVE_HBAR is above CFO_MAX_MOVE_HBAR, so no move could ever be both allowed and approved");
  if (!bad("CFO_MIN_RUNWAY_HOURS") && !bad("CFO_TARGET_RUNWAY_HOURS") && get("CFO_MIN_RUNWAY_HOURS") && get("CFO_TARGET_RUNWAY_HOURS") && num("CFO_MIN_RUNWAY_HOURS") > num("CFO_TARGET_RUNWAY_HOURS"))
    problems.push("CFO_MIN_RUNWAY_HOURS is above CFO_TARGET_RUNWAY_HOURS");
  if (get("CFO_AUTO") === "1" && (!get("CFO_ACCOUNT_ID") || !(get("CFO_PRIVATE_KEY") || get("CFO_KEY")))) problems.push("CFO_AUTO=1 needs CFO_ACCOUNT_ID and CFO_PRIVATE_KEY");
  return problems;
}

/** Stops the process with the whole list when anything is wrong. Skipped under tests, which set their own fixed environment. */
export function assertConfig(env: Env = process.env) {
  const problems = configProblems(env);
  if (!problems.length) return;
  console.error(`Autark will not start: ${problems.length} setting${problems.length === 1 ? " is" : "s are"} wrong.\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
