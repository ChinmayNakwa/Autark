// The shapes the API sends and the web app reads, in one place. Types only: nothing here runs.
// The API checks its own responses against these (apps/api/tests/wireContract.test.ts), so a field renamed on one side
// stops the typecheck instead of breaking a page at run time.

export type Category = "data" | "inference" | "scraping";

export type LedgerStatus =
  | "paid"
  | "paid_output_rejected"
  | "refused"
  | "failed_not_charged"
  | "unconfirmed";

export interface Reputation {
  attempts: number;
  successes: number;
  successRate: number;
  medianLatencyMs: number | null;
  score: number;
  isNew: boolean;
}

export interface Service {
  id: string;
  name: string;
  category: Category;
  endpoint: string;
  method: "GET" | "POST";
  price: string;
  network: string;
  asset: string;
  payTo: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  description: string;
  owner: string;
  /** What probing the endpoint's real 402 found: verified = matches the listing, mismatch = contradicts it, unchecked = could not tell. */
  verification: "verified" | "mismatch" | "unchecked";
  verificationNote: string;
  verifiedAt: string | null;
  reputation: Reputation;
  /** Summary of the no-KYC credibility checks; null until the server has scored the listing. */
  credibility?: { score: number; level: CredibilityLevel } | null;
  /** Set when this listing is an agent chain: the sellers it hires and pays to do the job. */
  chain?: { hires: string[] } | null;
  /** MCP tools only: what the seller's server says the tool does. Buyer agents never pick "write" by themselves. */
  access?: "read" | "write" | "unknown";
  /** What the listing is: a chain (hires and pays other sellers), an AI agent (hosted LLM seller) or a data API (everything else). */
  kind?: Kind;
}

export type Kind = "chain" | "agent" | "data";

export type CredibilityLevel = "high" | "medium" | "low" | "unproven";

export interface CredibilityCheck {
  id: "protocol" | "ownership" | "track_record" | "stake" | "wallet_history" | "transport" | "tenure";
  label: string;
  status: "pass" | "partial" | "fail" | "unknown";
  points: number;
  max: number;
  detail: string;
}

export interface Credibility {
  score: number;
  level: CredibilityLevel;
  checks: CredibilityCheck[];
  computedAt: string;
}

export interface StakePosition {
  staked: string;
  stakedUsdc: string;
  unlockAt: number;
  /** Key that signs the seller's receipts; null = none registered. */
  receiptSigner: string | null;
  /** A receipt signer is registered, so 2 of 3 verifiers can slash the bond for junk. */
  slashable: boolean;
}

export type CompareMetric = "reputation" | "successRate" | "cheapness" | "speed" | "credibility" | "stake";

export interface CompareCandidate {
  rank: number;
  id: string;
  name: string;
  owner: string;
  payTo: string;
  price: string;
  priceUsdc: string;
  verification: Service["verification"];
  verificationNote: string;
  reputation: Reputation;
  credibility: Credibility | null;
  stake: StakePosition;
  history: { ts: string; status: LedgerStatus; latencyMs: number }[];
  metrics: Record<CompareMetric, number>;
}

export interface CompareResponse {
  category: Category;
  scope: string;
  otherInCategory: number;
  rules: string[];
  candidates: CompareCandidate[];
  decisions: { ahead: string; behind: string; rule: "verification" | "reputation" | "price" | "credibility" | "latency" | "tie"; detail: string }[];
  selection: { id: string; rank: number; verdict: string } | null;
}

export interface StakeOverview {
  enabled: boolean;
  contract?: string;
  /** Pays the gas for every relayed call and earns the fees; it has no powers over the bonds. */
  relayer?: { address: string; eth: string; low: boolean; txs: number; gasEth: string; feesUsdc: string };
  verifiers?: string[];
  claims?: { open: number; oldestOpenMinutes: number | null };
  cooldownSeconds?: number;
  totalStakedUsdc?: string;
  minStake?: string;
  stakeFee?: string;
  slashFee?: string;
  explorer?: string;
  sellers: (StakePosition & { payTo: string; slashedCount: number; slashed: string })[];
}

/** A junk-output claim against a seller's bond. Kind 1 rests on the seller's own receipt; kind 2 (no valid receipt) can be rebutted. */
export interface StakeClaim {
  id: number;
  ledgerId: number;
  evidence: string;
  seller: string;
  buyer: string;
  state: "new" | "open" | "proposed" | "executed" | "vetoed" | "expired" | "rejected" | "not_slashable" | "no_bond";
  kind: 1 | 2 | null;
  amount: string | null;
  claimId: string | null;
  /** Unix ms when the refund can execute (proposed claims). */
  executeAfter: number | null;
  signatures: string[];
  rebuttal: { receipt: string; body: string } | null;
  /** Unix seconds until which verifiers can veto after a rebuttal. */
  vetoDeadline: number | null;
  vetoSignatures: string[];
  paid: string | null;
  proposeTx: string | null;
  closeTx: string | null;
  lastError: string | null;
  createdAt: number;
  closedAt: number | null;
}

export type PriorityFactor = "retry" | "waited" | "progress" | "reliability" | "smallness";

export interface QueueStatus {
  weights: Record<PriorityFactor, number>;
  perWallet: number;
  perSeller: number;
  maxWaitMs: number;
  busy: { wallets: Record<string, number>; sellers: Record<string, number> };
  queue: { position: number; label: string; wallet: string; priority: number; factors: Record<PriorityFactor, number>; waitedMs: number }[];
  contention: {
    ts: string;
    wallet: string;
    winner: { label: string; priority: number; factors: Record<PriorityFactor, number> };
    waiting: { label: string; priority: number; factors: Record<PriorityFactor, number> }[];
    reason: string;
  }[];
}

export interface LedgerEntry {
  id: number;
  ts: string;
  run_id: string | null;
  buyer: string;
  seller: string;
  service_id: string | null;
  service_name: string;
  endpoint: string;
  listed: string;
  asked: string | null;
  paid: string;
  tx_hash: string | null;
  status: LedgerStatus;
  reason: string | null;
  latency_ms: number;
  explorer: string | null;
  listed_usdc: string;
  asked_usdc: string | null;
  paid_usdc: string;
}

export interface Sale {
  id: number;
  ts: string;
  seller: string;
  payer: string | null;
  amount: string;
  tx_hash: string | null;
  status: string;
  reason: string | null;
  latency_ms: number;
  explorer: string | null;
  amount_usdc: string;
}

export interface Purchase {
  step: string;
  service: string;
  serviceId: string;
  category: Category;
  seller: string;
  why: string;
  status: string;
  listed: string;
  asked?: string;
  paid: string;
  txHash?: string;
  explorer?: string;
  reason?: string;
  latencyMs: number;
}

/** requesting = first request sent; quoted = a 402 passed the checks; settling = signed, seller working and settling on chain. */
export type CallPhase = "requesting" | "quoted" | "settling";

/** A paid call happening right now. It leaves `Run.inflight` when its Purchase is recorded. */
export interface InflightCall {
  id: number;
  step: string;
  service: string;
  serviceId: string;
  phase: CallPhase;
  asked?: string;
  /** Present while the call waits for a slot in the priority scheduler. */
  queue?: { priority: number; position: number; waitedMs: number; factors: Record<PriorityFactor, number> };
  startedAt: string;
  phaseAt: string;
}

export interface RunResultBook {
  title: string;
  rating: number;
  price_gbp: number;
  url: string;
  summary_hi: string | null;
  [priceKey: string]: unknown;
}

export interface RunResult {
  currency: string;
  fxRate: number | null;
  fxDate: string | null;
  pagesScraped: number[];
  pagesMissing: number[];
  books: RunResultBook[];
}

/** Result of an agent run: a written answer plus named outputs the agent chose to hand back. */
export interface AgentResult {
  answer: string;
  outputs: Record<string, unknown>;
  turns?: number;
  dryRun?: boolean;
}

export interface QuoteLine {
  turn: number;
  as: string;
  service: string;
  category: Category;
  estimate: string;
  purpose?: string;
  skipped?: boolean;
}

export interface Quote {
  lines: QuoteLine[];
  total: string;
  byCategory: Partial<Record<Category, string>>;
  note: string;
}

export type RunStateName =
  | "running"
  | "completed"
  | "partial"
  | "needs_more_budget"
  | "failed"
  | "interrupted";

export interface Run {
  id: string;
  task: string;
  budget: string;
  maxConcurrency: number;
  state: RunStateName;
  log: string[];
  planner?: string;
  /** agent = the LLM planned the run; legacy = built-in books pipeline (fallback). */
  mode?: "agent" | "legacy";
  dryRun?: boolean;
  quote?: Quote;
  purchases: Purchase[];
  inflight?: InflightCall[];
  result?: RunResult | AgentResult | null;
  explanation?: string;
  spent?: string;
  remaining?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface SellerInfo {
  id: string;
  payTo: string;
  endpoint: string;
  adversarial: boolean;
}

export interface Info {
  network: string;
  /** What sellers are paid in (Hedera: an HTS token id, or 0.0.0 for HBAR). */
  asset: { id: string; symbol: string; decimals: number };
  /** Prefix for a transaction link on the rail's explorer (HashScan on Hedera). */
  explorerTx: string;
  facilitator: string;
  publicBaseUrl: string;
  buyer: string | null;
  sellers: SellerInfo[];
  llm: { host: string; model: string; available: boolean };
  buyerTokenRequired: boolean;
  /** Cap of the shared demo wallet (signed-in users get their own, see AgentWalletInfo). null when the server can't read it. */
  spendCap: SpendCapStatus | null;
  /** Last pass of each background worker that has run. */
  workers: Record<string, { lastTick: string; ok: boolean }>;
}

export interface ServicesResponse {
  services: Service[];
}

export interface LedgerResponse {
  totalPaid: string;
  totalPaidUsdc: string;
  unconfirmedCount?: number;
  entries: LedgerEntry[];
}

export interface SalesResponse {
  sales: Sale[];
}

/** /registry/desk/books — Export Desk firm P&L + solvency + HCS feed. */
export interface DeskBooks {
  agent: string;
  serviceId: string;
  accountId: string;
  asset: string;
  assetSymbol: string;
  status: string;
  priceUnits: string;
  priceDisplay: string;
  priceBps: number;
  balanceUnits: string;
  balanceDisplay: string;
  runwayHours: number;
  revenueUnits: string;
  revenueDisplay: string;
  cogsUnits: string;
  cogsDisplay: string;
  marginUnits: string;
  marginDisplay: string;
  marginPct: number;
  jobsSold: number;
  supplierPays: number;
  note: string;
  hcsTopic: string | null;
  hcsExplorer: string | null;
  explorerTxPrefix: string;
  events: {
    id: number;
    ts: string;
    kind: string;
    payload: unknown;
    hcs_tx_id: string | null;
    sequence_number: number | null;
    explorer: string | null;
  }[];
  revenue: {
    id: number;
    ts: string;
    payer: string;
    amount: string;
    amountDisplay: string;
    tx_hash: string | null;
    explorer: string | null;
    status: string;
  }[];
  cogs: {
    id: number;
    ts: string;
    seller: string;
    amount: string;
    amountDisplay: string;
    tx_hash: string | null;
    explorer: string | null;
    status: string;
  }[];
}

export type AttackKind = "overcharge" | "wrong_payto" | "bad_terms" | "unsafe_endpoint" | "junk_output" | "prompt_injection" | "replay";

/** /registry/attacks: every attack the buyer stopped, by kind. */
export interface AttackSummary {
  attacks: { kind: AttackKind; label: string; count: number; lastAt: string | null }[];
  total: number;
  notPaidUnits: string;
  notPaidUsdc: string;
}

/** Settings of a Sell-tab LLM agent. The API key itself is never sent to the browser. */
/** The parts of a JSON Schema the Sell tab reads. */
export interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  items?: JsonSchema;
  description?: string;
  [key: string]: unknown;
}

/** Where one input field of a chain step comes from. */
export type ChainSource = { from: "buyer"; field: string } | { from: "fixed"; value: unknown } | { from: "step"; step: number; field: string; fallback?: unknown };

/** When to leave a step out: looks at a buyer field or an earlier step's output. */
export interface ChainSkipIf {
  when: { from: "buyer"; field: string } | { from: "step"; step: number; field: string };
  test: "empty" | "not_empty" | "equals";
  value?: unknown;
}

export interface ChainStepForm {
  serviceId: string;
  input: Record<string, ChainSource>;
  skipIf?: ChainSkipIf;
}

/** What one chain has earned and spent, over its last 500 runs. Amounts are USDC smallest units. */
export interface ChainStats {
  /** Buyer requests that were paid. */
  calls: number;
  /** Buyer requests that failed (the buyer was not charged). */
  failures: number;
  revenue: string;
  /** Paid to suppliers, failed and test runs included. */
  cost: string;
  profit: string;
  recent: { ts: string; kind: "sale" | "test"; outcome: "ok" | "failed"; cost: string; earned: string; stepsPaid: number; stepsCached: number; error: string | null }[];
}

/** What the Sell tab gets back about one of the wallet's agent chains. */
export interface ChainInfo {
  steps: ChainStepForm[];
  /** USDC smallest units. */
  subBudget: string;
  hires: string[];
  stats: ChainStats;
  /** The optional last step written by the owner's own model (never the key). */
  finish: { host: string; model: string; prompt: string; hasKey: boolean } | null;
}

export interface ChainQuote {
  steps: { serviceId: string; name: string; category: Category; price: string; skippable: boolean }[];
  /** All amounts in USDC smallest units. */
  cost: string;
  /** What a call costs when every skippable step is skipped. */
  minCost: string;
  subBudget: string;
  price: string;
  margin: string;
  category: Category;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
  agentWallet: { address: string; balance: string | null; enough: boolean | null };
}

export interface ChainTestResult {
  output: {
    /** Written by the chain owner's own model, when the chain finishes with one. */
    answer?: string;
    result: unknown;
    steps: { service: string; output: unknown }[];
    hired: { service: string; category: string; status: string; paid: string; tx_hash?: string }[];
    cost_units: string;
  };
  ms: number;
}

export interface AgentInfo {
  host: string;
  model: string;
  systemPrompt: string;
  hasKey: boolean;
}

export interface AgentWalletInfo {
  user: string;
  /** The agent's Hedera account once it has one, before that the EVM address of its key. */
  address: string;
  /** Always the agent key's 0x alias; MetaMask funding must send here (not the long-zero of accountId). */
  evmAddress?: string;
  /** The agent's own Hedera account (0.0.x), or null until it is created. */
  accountId: string | null;
  /** True when the server can create the account now (it has an operator account). */
  canCreateAccount: boolean;
  network: string;
  asset: string;
  /** Payment-asset smallest units (tinybars for HBAR); null when the chain could not be read. */
  balance: string | null;
  balanceUsdc: string | null;
  balanceError: string | null;
  spendCap: SpendCapStatus;
  explorer: string;
  /** The user's own model provider settings for planning (never the key). null = their runs plan on the server's key. */
  plannerLlm: { host: string; model: string; hasKey: boolean } | null;
  withdrawals: { id: number; ts: string; amount_usdc: string; status: "settled" | "failed" | "unknown"; tx_hash: string | null; explorer: string | null; reason: string | null }[];
}

/** What the Sell tab may know about one MCP-tool listing. The token itself never leaves the server. */
export interface McpInfo {
  serverId: string;
  url: string;
  tool: string;
  hasToken: boolean;
  /** What the last background check of the server found wrong, or null. */
  problem: string | null;
}

export interface McpTool {
  name: string;
  description: string;
  usable: boolean;
  /** What the server says the tool does. "unknown" is common: the hints are optional. */
  access: "read" | "write" | "unknown";
  /** The current price in USDC smallest units when the tool is already on sale. */
  listedPrice: string | null;
  /** Placeholder input for the free test call. */
  sample: unknown;
}

export interface McpToolsLoaded {
  url: string;
  /** The listing group name this server gets when the seller gives none. */
  name: string;
  hasToken: boolean;
  tools: McpTool[];
}

export interface McpSaved {
  serverId: string;
  name: string;
  url: string;
  listed: Service[];
  skipped: { tool: string; reason: string }[];
  removed: string[];
  hasToken: boolean;
}

/** A wallet's rolling spend cap, as the API's SpendCap.status() reports it. Amounts are in the rail's asset. */
export interface SpendCapStatus {
  enabled: boolean;
  windowMinutes: number;
  limitDisplay: string;
  usedDisplay: string;
  remainingDisplay: string;
}

/** One name in the agent fleet on ENS (Sepolia), as the API's last sync read it. */
export interface FleetMember {
  name: string;
  label: string;
  serviceId: string | null;
  serviceName: string | null;
  description: string | null;
  category: string | null;
  payTo: string | null;
  price: string | null;
  asset: string | null;
  network: string | null;
  endpoint: string | null;
  mcpEndpoint: string | null;
  status: string | null;
  acceptsAssets: string[];
  problems: string[];
  /** ENSIP-28: accounts the name lists on Hedera, each with whether its own signed consent verifies. */
  ownedAccounts: { address: string; accountId: string | null; verified: boolean; expiresAt: number | null; reason?: string }[];
  payeeConsented: boolean | null;
  /** ENSIP-25: ERC-8004 registry entries, checked from the name and back from the registry. */
  registrations: { agentRegistry: string; agentId: string; ensRecord: boolean; registryNamesThis: boolean | null; owner: string | null; verified: boolean }[];
  listing: { payTo: string; price: string; verification: string; follows: boolean } | null;
  sales: { calls: number; paid: string };
}

/** The ENS status watcher: each agent's HCS status copied onto its name's agent-status record. */
export interface EnsWatcherView {
  enabled: boolean;
  intervalSec: number;
  topic: string | null;
  publishers: string[];
  minGapMin: number;
  lastRun:
    | {
        at: string;
        ledger: { source: "hcs" | "local"; topic: string | null; lastSequence: number | null; untrusted: number };
        claims: { agent: string; status: string; ts: string; runwayHours: number }[];
        written: { name: string; from: string | null; to: string; tx: string }[];
        failed: { name: string; to: string; error: string; tx: string | null }[];
        skips: { name: string; reason: string }[];
      }
    | { at: string; error: string }
    | null;
  writes: { id: number; ts: string; name: string; from: string | null; to: string; claimTs: string; runwayHours: number | null; ok: boolean; error: string | null; tx: string | null; url: string | null }[];
}

export interface FleetView {
  enabled: boolean;
  parent: string | null;
  chain: { name: "sepolia"; chainId: number; resolver: string | null; universalResolver: string };
  readAt: string | null;
  lastSync: { at: string; error?: string; summary?: { names: number; updated: string[]; problems: { name: string; problems: string[] }[] } } | null;
  members: FleetMember[];
  refusals: { id: number; ts: string; serviceId: string | null; serviceName: string; reason: string }[];
}

// ---------------------------------------------------------------------------------------------------------------------
// CFO (GET /registry/cfo)
// ---------------------------------------------------------------------------------------------------------------------

export type CfoHealthState = "ok" | "degraded" | "unsafe";

export interface CfoVenueHealth {
  venue: "xsauce" | "bonzo";
  state: CfoHealthState;
  reasons: string[];
}

export interface CfoAction {
  kind: "hold" | "buy" | "stake" | "unstake" | "top_up" | "sweep";
  /** Tinybars as a string, or "all" for a full unstake. */
  amount?: string;
  agent?: string;
}

export type CfoDataReceipt =
  | { source: "x402"; service: string; paidTinybars: string; txHash: string | null; explorer: string | null }
  | { source: "direct"; reason: string };

export interface CfoDecision {
  id: number;
  ts: string;
  trigger: string;
  source: "llm" | "rules" | "circuit-breaker" | "manual" | string;
  action: CfoAction;
  reason: string;
  verdict: { allowed: boolean; needsApproval: boolean; emergency: boolean; reasons: string[] };
  status: "running" | "executed" | "held" | "refused" | "pending" | "rejected" | "failed" | "expired";
  inputs: { data?: CfoDataReceipt; drill?: string | null; note?: string; [k: string]: unknown };
  steps: { step: string; hash: string; url: string }[];
  error: string | null;
  hcs_tx_id: string | null;
  hcs_sequence: number | null;
  decided_by: string | null;
  updated_at: string;
}

export interface CfoView {
  agent: string;
  accountId: string;
  evmAddress: string;
  network: string;
  auto: boolean;
  intervalMin: number;
  auditTopic: string | null;
  auditExplorer: string | null;
  ledger: { source: "hcs" | "local"; topic: string | null; lastSequence: number | null; events: number; untrusted: number };
  data: CfoDataReceipt;
  positions: { liquidHbar: number; stakedHbar: number; xsauce: number; sauceValue: number; valuedBy: "v2" | "v1" | "unknown" | "none"; dcaSauce: number };
  dca: { maxBuyHbar: number; dailyBudgetHbar: number; boughtTodayHbar: number; vsAveragePct: number | null; volatilityPct: number | null; samples: number; samplesNeeded: number } | null;
  agents: {
    agent: string;
    accountId: string;
    balanceHbar: number;
    spendPerHourHbar: number;
    revenuePerHourHbar: number;
    runwayHours: number | null;
    reportedStatus: string | null;
    eventsInWindow: number;
  }[];
  market: {
    ts: string;
    hbarUsd: { network: number | null; saucer: number | null };
    hbarPerSauce: { v2: number | null; v1: number | null };
    xsauceRatio: number | null;
    stakingApyPct: number | null;
    bonzo: { paused: boolean; active: boolean; frozen: boolean; oracleOk: boolean; preflightOk: boolean; preflightReason: string | null; liquidity: string } | null;
  };
  venues: { xsauce: CfoVenueHealth; bonzo: CfoVenueHealth };
  policy: {
    maxMoveHbar: number;
    approveAboveHbar: number;
    gasReserveHbar: number;
    minRunwayHours: number;
    targetRunwayHours: number;
    cooldownMin: number;
    gasPerCallHbar: number;
    requireBreakEven: boolean;
    horizonDays: number;
    sweepEnabled: boolean;
    maxSlippageBps: number;
    maxPriceDeviationPct: number;
    maxPoolGapPct: number;
    maxJumpPct: number;
  };
  drills: Record<string, string>;
  decisions: CfoDecision[];
  pending: CfoDecision[];
}

/** The fleet's review queue for spawn / prune proposals (GET /registry/governance). */
/** What an approved proposal will do, by kind: repoint a name to another listing, retire a name, or spawn a child desk. */
export type GovernancePlan =
  | { from: string | null; to: string; toPayTo: string; toPrice: string }
  | { label: string; from: string | null }
  | { parent: string; label: string; serviceId: string; seed: string };

export interface GovernanceProposal {
  id: number;
  ts: string;
  kind: "repoint" | "retire" | "spawn";
  name: string;
  summary: string;
  reason: string;
  plan: GovernancePlan;
  status: "pending" | "executing" | "executed" | "failed" | "rejected" | "cancelled" | "expired";
  expiresAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  error: string | null;
}

export interface GovernanceLogEntry {
  ts: string;
  source: "proposal" | "watcher" | "payment check" | "warden";
  name: string;
  action: string;
  verdict: "allowed" | "rejected" | "held";
  reason: string | null;
  chain: "sepolia" | "hedera" | null;
  url: string | null;
  proposalId: number | null;
}

export interface GovernanceView {
  enabled: boolean;
  operatorConfigured: boolean;
  parent: string | null;
  settings: {
    sellerFloor: string;
    pruneAfterMin: number;
    spawnAfterJobs: number;
    spawnSeed: string;
    spawnReserve: string;
    spawnMax: number;
    proposalTtlHours: number;
  };
  lastRun:
    | {
        at: string;
        sellers: { name: string; serviceId: string; balance: string | null; balanceDisplay: string | null; status: string | null; published: boolean; error?: string }[];
        watching: { name: string; since: string | null; dueAt: string | null; replacement: string | null; note: string }[];
        spawn: {
          jobs: number;
          needJobs: number;
          children: number;
          maxChildren: number;
          deskBalance: string | null;
          needBalance: string;
          deskBalanceDisplay: string | null;
          needBalanceDisplay: string;
          nextLabel: string;
          note: string;
        } | null;
        filed: { id: number; kind: string; name: string }[];
        expired: number;
      }
    | { at: string; error: string }
    | null;
  pending: GovernanceProposal[];
  proposals: GovernanceProposal[];
  children: { serviceId: string; label: string; kind: "child" | "standby"; parent: string | null; accountId: string; evm: string; createdAt: string; name: string | null }[];
  log: GovernanceLogEntry[];
}

/** The Bloxchain Warden: the governed account that holds the fleet's scoped ENS roles. */
export interface WardenView {
  enabled: boolean;
  account: string | null;
  accountUrl: string | null;
  owner: string | null;
  broadcaster: string | null;
  agent: string | null;
  resolver: string | null;
  timeLockHours: number | null;
  textKeys: readonly string[];
  rules: { action: string; outcome: "allowed" | "held" | "rejected"; enforcedBy: string }[];
  pending: {
    txId: string;
    operation: string;
    name: string | null;
    key: string | null;
    value: string | null;
    requester: string;
    releaseTime: string | null;
    requestedUrl: string | null;
  }[];
  checkedAt: string | null;
  error: string | null;
}

/** GET /registry/mine/firm: the signed-in wallet's own firm. Amounts are base units of the payment asset. */
export interface FirmView {
  /** Changes waiting for the owner's approval. */
  proposals: { id: number; listingId: string; kind: "pause" | "price" | "replace_step"; summary: string; createdAt: string }[];
  /** Newest first. */
  activity: { id: number; ts: string; listingId: string | null; action: string; detail: string }[];
  windowDays: number;
  wallet: { accountId: string | null; balance: string | null; runwayDays: number | null };
  totals: { earned: string; spent: string; sales: number };
  listings: {
    id: string;
    name: string;
    kind: "chain" | "agent" | "mcp" | "external";
    price: string;
    verification: string;
    paused: boolean;
    earningsSource: "sales" | "autark";
    sales: number;
    earned: string;
    cost: string;
  }[];
  advice: { level: "warn" | "info"; listingId: string | null; text: string }[];
  limits: { dailyLimit: string | null; lowBalance: string | null; spentToday: string; platform: { limit: string; windowMinutes: number } };
}

export interface DcaDecision {
  id: number;
  ts: string;
  token: string;
  kind: "buy" | "hold" | "sell";
  source: string;
  /** Tinybars for a buy; the token's base units for a sale. */
  amount: string;
  reason: string;
  status: "running" | "executed" | "held" | "refused" | "failed";
  note: string | null;
  steps: { step: string; hash: string; url: string }[];
  hcs_sequence: number | null;
}

export interface DcaView {
  available: boolean;
  token: string;
  tokens: string[];
  accountId: string | null;
  walletHbar: number | null;
  held: number;
  price: number | null;
  safe: boolean;
  safety: string;
  vsAveragePct: number | null;
  volatilityPct: number | null;
  samples: number;
  samplesNeeded: number;
  savings: { days: number; earnedHbar: number; setAsideHbar: number; savedHbar: number; availableHbar: number };
  settings: { maxBuyHbar: number; sharePct: number };
  ceiling: { minBuyHbar: number; maxBuyHbar: number };
  decisions: DcaDecision[];
}

/** A firm's public page: only what a buyer needs. */
export interface PublicFirm {
  slug: string;
  name: string;
  since: string;
  windowDays: number;
  totals: { agents: number; sales: number; earned: string };
  agents: { id: string; name: string; kind: "chain" | "agent" | "mcp" | "external"; price: string; verification: string; sales: number }[];
}

export interface FirmProfile {
  slug: string;
  name: string;
  isPublic: boolean;
}
