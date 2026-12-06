import { config as loadDotenv } from "dotenv";

// Tests run on the fixed settings in vitest.config.ts only: a developer's apps/api/.env must not leak into them.
if (!process.env.VITEST) loadDotenv({ quiet: true });

const env = (key: string, fallback = "") => (process.env[key] ?? fallback).trim();

// ---------------------------------------------------------------------------------------------------------------------
// Payment rail. Autark pays on Hedera testnet through x402 + the Blocky402 facilitator. The values come from the
// environment so the same code can be pointed at another network in tests.
// ---------------------------------------------------------------------------------------------------------------------

/** CAIP-2 style network id the x402 payment requirements carry, e.g. "hedera:testnet". */
export const NETWORK = env("PAYMENT_NETWORK", "hedera:testnet") as `${string}:${string}`;
/** What sellers are paid in: an HTS token id ("0.0.x"), or "0.0.0" for HBAR. */
export const ASSET = env("PAYMENT_ASSET", "0.0.0");
/** Base-unit decimals of ASSET: HBAR has 8 (tinybars), USDC 6. */
export const ASSET_DECIMALS = Number(env("PAYMENT_ASSET_DECIMALS", ASSET === "0.0.0" ? "8" : "6"));
/** Display symbol of ASSET. */
export const ASSET_SYMBOL = env("PAYMENT_ASSET_SYMBOL", ASSET === "0.0.0" ? "HBAR" : "USDC");
/** Prefix for a transaction link; the rail appends the transaction id or hash. */
export const EXPLORER_TX = env("EXPLORER_TX", NETWORK.startsWith("hedera:") ? `https://hashscan.io/${NETWORK.split(":")[1]}/transaction/` : "");
/** The most a single paid call may cost, in ASSET units (display value in env, e.g. "0.10"). */
export const MAX_PRICE_UNITS = toUnits(env("MAX_PRICE", "0.10"));

/** EIP-712 domain of an EVM payment asset; only read when a listing is priced on an eip155 network. */
export const USDC_EIP712 = { name: env("PAYMENT_ASSET_EIP712_NAME", "USDC"), version: env("PAYMENT_ASSET_EIP712_VERSION", "2") } as const;

export const config = {
  port: Number(env("PORT", "4021")),
  get publicBaseUrl() {
    return env("PUBLIC_BASE_URL") || `http://localhost:${this.port}`;
  },
  /**
   * The public origin the fleet's ENS records point at (a tunnel or a deploy); empty = the fleet is only local.
   * PUBLIC_BASE_URL can stay local: calls to our own sellers go over loopback either way (localEndpoint).
   */
  get ensEndpointBase() {
    return env("ENS_ENDPOINT_BASE").replace(/\/$/, "");
  },
  // May listings point at private/loopback addresses? "auto" = only while nothing public points at this server: once
  // PUBLIC_BASE_URL or ENS_ENDPOINT_BASE is a public URL, strangers can register listings, and a private endpoint
  // would make this server fetch addresses on its own machine or network for them. Our own sellers stay allowed.
  get allowPrivateEndpoints() {
    const v = env("ALLOW_PRIVATE_ENDPOINTS", "auto").toLowerCase();
    if (v === "true") return true;
    if (v === "false") return false;
    const local = (u: string) => {
      const host = new URL(u).hostname;
      return host === "localhost" || host.startsWith("127.") || host === "[::1]";
    };
    return local(this.publicBaseUrl) && (!this.ensEndpointBase || local(this.ensEndpointBase));
  },
  // The UI's own addresses: a wallet sign-in message naming any other site is refused, so a phishing page cannot reuse one.
  get siteOrigins() {
    return env("SITE_ORIGINS", "http://localhost:3000,http://localhost:3001")
      .split(",")
      .map((o) => o.trim().replace(/\/$/, ""))
      .filter(Boolean);
  },
  // Shared with the UI's proxy (apps/web/proxy.ts) so its visitor-IP header can be trusted; unset = never trusted.
  get proxySecret() {
    return env("PROXY_SECRET");
  },
  facilitatorUrl: env("FACILITATOR_URL", "https://api.testnet.blocky402.com"),
  /** EVM chain id named in the wallet sign-in message: Hedera testnet 296, mainnet 295. */
  signInChainId: Number(env("SIGN_IN_CHAIN_ID", env("HEDERA_NETWORK", "testnet") === "mainnet" ? "295" : "296")),
  hedera: {
    network: env("HEDERA_NETWORK", "testnet"),
    mirrorUrl: env("HEDERA_MIRROR_URL", "https://testnet.mirrornode.hedera.com/api/v1").replace(/\/$/, ""),
    jsonRpcUrl: env("HEDERA_JSON_RPC", "https://testnet.hashio.io/api"),
    operatorId: env("HEDERA_OPERATOR_ID"),
    operatorKey: env("HEDERA_OPERATOR_KEY"),
  },
  /**
   * The agent fleet on ENS (Sepolia, ENSv2). With a parent name and an RPC set, listings of fleet members follow their
   * ENS records and every payment to one is checked against its record first. ENS_SYNC=0 turns it off.
   */
  ens: {
    parent: env("ENS_PARENT_NAME"),
    rpc: env("SEPOLIA_RPC"),
    /** The fleet's resolver (written by scripts/ens-register.ts); shown on the fleet page, not needed to read. */
    resolver: env("ENS_RESOLVER"),
    /** The sub-registry attached to the parent name (scripts/ens-subregistry.ts): each firm's name is a label in it with a resolver of its own. */
    subregistry: env("ENS_SUBREGISTRY"),
    /** Owns the fleet's resolver; the status watcher signs its `agent-status` writes with it (Sepolia gas). */
    adminKey: env("ENS_ADMIN_KEY") as `0x${string}` | "",
    /**
     * The status watcher copies each agent's latest HCS status onto its name's `agent-status` record.
     * On whenever ENS sync is on and ENS_ADMIN_KEY and ENS_RESOLVER are set; ENS_WATCH=0 turns it off.
     */
    get watch() {
      return Boolean(this.enabled && this.adminKey && this.resolver && env("ENS_WATCH", "1") !== "0");
    },
    watchIntervalSec: Number(env("ENS_WATCH_INTERVAL_SEC", "60")),
    get enabled() {
      return Boolean(this.parent && this.rpc && env("ENS_SYNC", "1") !== "0");
    },
  },
  /**
   * The Warden: a Bloxchain governed account (BasicAccount on Sepolia) that holds scoped ENS resolver roles for the
   * fleet. The agent key may make routine text edits through it at once, and may only *request* a payee change, which
   * waits for the owner (ENS_ADMIN_KEY) to approve or cancel. Keys are written by scripts/warden-setup.ts.
   */
  warden: {
    account: env("WARDEN_ACCOUNT") as `0x${string}` | "",
    broadcasterKey: env("WARDEN_BROADCASTER_KEY") as `0x${string}` | "",
    agentKey: env("WARDEN_AGENT_KEY") as `0x${string}` | "",
    get enabled() {
      return Boolean(this.account && this.broadcasterKey && this.agentKey && config.ens.adminKey && config.ens.rpc && config.ens.resolver);
    },
  },
  /** @deprecated EVM RPC used only by the old Base Sepolia payment code. */
  rpcUrl: env("EVM_RPC", env("BASE_SEPOLIA_RPC", "https://sepolia.base.org")),
  // The shared demo buyer: an ECDSA (secp256k1) key, hex. On Hedera the account id is needed too.
  buyerPrivateKey: env("BUYER_PRIVATE_KEY") as `0x${string}` | "",
  buyerAccountId: env("BUYER_ACCOUNT_ID"),
  buyerToken: env("BUYER_TOKEN"),
  // Wallets that may act as the operator (0x... or 0.0.x, comma separated). Compared in lower case, as sessions store them.
  get ownerWallets() {
    return env("OWNER_WALLETS")
      .split(",")
      .map((a) => a.trim().toLowerCase())
      .filter(Boolean);
  },
  // For scripts only (header x-admin-token); the web app never uses it. Empty = off.
  adminToken: env("ADMIN_TOKEN"),
  // 64 hex characters (32 bytes). Encrypts secrets stored in the database: sellers' API keys and per-user agent keys.
  secretsKey: env("SECRETS_KEY"),
  // Wallet-wide spend cap across all runs; SPEND_CAP=0 turns it off. SPEND_CAP_USDC is the old name.
  spendCap: {
    limit: toUnits(env("SPEND_CAP", env("SPEND_CAP_USDC", "0.5"))),
    windowMs: Number(env("SPEND_CAP_WINDOW_MIN", "60")) * 60_000,
  },
  // Reputation: a call's weight halves every REPUTATION_HALF_LIFE_HOURS; fewer than REPUTATION_NEW_ATTEMPTS calls = "new".
  reputation: {
    halfLifeMs: Number(env("REPUTATION_HALF_LIFE_HOURS", "6")) * 3_600_000,
    newAttempts: Number(env("REPUTATION_NEW_ATTEMPTS", "3")),
  },
  // SELLER_PROCESSES=on runs every built-in seller as its own process (own port, own SQLite file) behind the same public URLs.
  // Where the background loops (CFO, governance, ENS watcher, DCA, settlement resolver) run: "inline" = in this web server
  // (default), "off" = never here (a separate `npm run worker` process runs them), "only" is what that worker process sets.
  get runWorkers(): "inline" | "off" {
    return env("RUN_WORKERS", "inline").toLowerCase() === "off" ? "off" : "inline";
  },
  sellerProcesses: env("SELLER_PROCESSES", "off").toLowerCase() === "on",
  sellerBasePort: Number(env("SELLER_BASE_PORT", "4100")),
  seedAdversarial: env("SEED_ADVERSARIAL", "false") === "true",
  /**
   * The server's LLM, reached through the Vercel AI SDK's OpenAI-compatible provider. Works with local Ollama
   * (http://127.0.0.1:11434), Ollama Cloud (https://ollama.com), or any OpenAI-compatible endpoint. LLM_* wins over
   * the older OLLAMA_* names.
   */
  llm: {
    baseUrl: env("LLM_BASE_URL", env("OLLAMA_HOST", "http://127.0.0.1:11434")).replace(/\/$/, ""),
    model: env("LLM_MODEL", env("OLLAMA_MODEL", "qwen2.5:7b")),
    apiKey: env("LLM_API_KEY", env("OLLAMA_API_KEY")),
  },
  /** @deprecated alias of config.llm for code legacy. */
  get ollama() {
    return { host: this.llm.baseUrl, model: this.llm.model, apiKey: this.llm.apiKey };
  },
  // Where each built-in seller is paid (Hedera account ids on testnet).
  payTo: {
    shelfScraper: env("PAYTO_SHELF_SCRAPER"),
    cheapScraper: env("PAYTO_CHEAP_SCRAPER"),
    fxRates: env("PAYTO_FX_RATES"),
    hindiSummary: env("PAYTO_HINDI_SUMMARY"),
    cityInfo: env("PAYTO_CITY_INFO"),
    sentiment: env("PAYTO_SENTIMENT"),
    junkFx: env("PAYTO_JUNK_FX"),
    mirrorScraper: env("PAYTO_MIRROR_SCRAPER"),
    promoScraper: env("PAYTO_PROMO_SCRAPER"),
    attacker: env("PAYTO_ATTACKER"),
    travelBrief: env("PAYTO_TRAVEL_BRIEF"),
    defiPulse: env("PAYTO_DEFI_PULSE"),
  },
  // The agent-chain seller pays the sellers it hires from this account (testnet only).
  travelBriefKey: env("TRAVEL_BRIEF_KEY") as `0x${string}` | "",
  travelBriefAccountId: env("TRAVEL_BRIEF_ACCOUNT_ID"),
  /**
   * The fleet's spawn / prune loop. Sellers publish their own status from their balance; a name insolvent for
   * PRUNE_AFTER_MIN is proposed for repointing (or dropping), and a desk with SPAWN_AFTER_JOBS paid jobs since the last
   * spawn proposal is proposed a funded child. Every proposal waits for a person (the Governance page) before anything
   * is written. On whenever the ENS watcher is; GOVERNANCE_LOOP=0 turns it off.
   */
  fleet: {
    /** A seller holding less than this (display units of the payment asset) publishes itself insolvent. */
    sellerFloor: toUnits(env("SELLER_FLOOR", "1")),
    pruneAfterMin: Number(env("PRUNE_AFTER_MIN", "10")),
    spawnAfterJobs: Number(env("SPAWN_AFTER_JOBS", "5")),
    /** Moved from the desk into a new child's account. */
    spawnSeed: toUnits(env("SPAWN_SEED", "2")),
    /** The desk must keep at least this after paying the seed. */
    spawnReserve: toUnits(env("SPAWN_RESERVE", "5")),
    spawnMax: Number(env("SPAWN_MAX", "2")),
    proposalTtlHours: Number(env("PROPOSAL_TTL_HOURS", "24")),
    intervalSec: Number(env("GOVERNANCE_INTERVAL_SEC", "60")),
  },
  /**
   * Hedera Consensus Service topic for Export Desk ledger + status events (Most Profitable books).
   * Unset = events stay in SQLite only. Create one with `npx tsx scripts/hcs-topic.ts` from apps/api.
   */
  hcs: {
    ledgerTopic: env("HCS_LEDGER_TOPIC"),
    /**
     * The topic has no submit key, so anyone can post to it. Only messages paid for by these accounts are read
     * (comma-separated; default: the operator, which publishes the desk's events).
     */
    get ledgerPublishers(): string[] {
      return env("HCS_LEDGER_PUBLISHERS", env("HEDERA_OPERATOR_ID"))
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    },
  },
  /**
   * The CFO: the fleet's treasury agent. It holds the reserve in its own account (CFO_ACCOUNT_ID / CFO_PRIVATE_KEY),
   * supplies idle HBAR to Bonzo, and pulls it out when an agent's runway drops or the venue looks unsafe.
   * CFO_AUTO=1 runs its decision loop every CFO_INTERVAL_MIN minutes; otherwise it only runs when asked.
   * Its decisions go to CFO_AUDIT_TOPIC on HCS when set (create one with scripts/hcs-topic.ts).
   */
  cfo: {
    accountId: env("CFO_ACCOUNT_ID"),
    privateKey: env("CFO_PRIVATE_KEY", env("CFO_KEY")),
    auditTopic: env("CFO_AUDIT_TOPIC"),
    auto: env("CFO_AUTO", "0") === "1",
    intervalMs: Number(env("CFO_INTERVAL_MIN", "10")) * 60_000,
    /** Guardrails, in HBAR. A move above approveAbove waits for a human; nothing above maxMove ever runs. */
    maxMoveHbar: Number(env("CFO_MAX_MOVE_HBAR", "5")),
    approveAboveHbar: Number(env("CFO_APPROVE_ABOVE_HBAR", "2")),
    /** HBAR the CFO always keeps in its own account for gas and emergency top-ups. */
    gasReserveHbar: Number(env("CFO_GAS_RESERVE_HBAR", "3")),
    /** Each agent should hold at least this many hours of runway; the CFO tops it up to targetRunwayHours. */
    minRunwayHours: Number(env("CFO_MIN_RUNWAY_HOURS", "6")),
    targetRunwayHours: Number(env("CFO_TARGET_RUNWAY_HOURS", "12")),
    /** Minutes between two moves of money (holds and refusals do not count). */
    cooldownMin: Number(env("CFO_COOLDOWN_MIN", "5")),
    /** Circuit breaker (percent): HBAR/USD sources apart, SAUCE V1/V2 pools apart, SAUCE V2 move between two looks. */
    maxPriceDeviationPct: Number(env("CFO_MAX_PRICE_DEVIATION_PCT", "5")),
    maxPoolGapPct: Number(env("CFO_MAX_POOL_GAP_PCT", "20")),
    maxJumpPct: Number(env("CFO_MAX_JUMP_PCT", "10")),
  },
};

// A function declaration (not a const) so `config` above can use it while the module is still evaluating.
/** "0.05" -> base units of ASSET. Exact string maths: money is never a float. */
export function toUnits(amount: number | string, decimals = ASSET_DECIMALS_RAW()): bigint {
  const [whole, frac = ""] = String(amount).split(".");
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
}

/** Base units of ASSET -> "0.050000" (always `decimals` fraction digits). */
export const fromUnits = (units: bigint | string | number, decimals = ASSET_DECIMALS): string => {
  const u = BigInt(units);
  const whole = u / 10n ** BigInt(decimals);
  const frac = (u % 10n ** BigInt(decimals)).toString().padStart(decimals, "0");
  return `${whole}.${frac}`;
};

// toUnits runs while this module is still initialising (MAX_PRICE_UNITS, config.spendCap), before ASSET_DECIMALS is
// assigned, so it reads the environment directly with the same rule.
function ASSET_DECIMALS_RAW(): number {
  const asset = (process.env.PAYMENT_ASSET ?? "0.0.0").trim();
  return Number((process.env.PAYMENT_ASSET_DECIMALS ?? (asset === "0.0.0" ? "8" : "6")).trim());
}

/** A fleet member's ENS name: `<label>.<ENS_PARENT_NAME>`. The parent falls back to autark.eth, the fleet this repo ships with. */
export const fleetName = (label: string): string => `${label}.${config.ens.parent || "autark.eth"}`;
