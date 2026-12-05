# Autark: engineering plan

Audience: Chinmay and Manasi as the two engineers. Product decisions are in [PLAN.md](./PLAN.md); this file is *how we build it*.

**Strategy: the marketplace's features, rebuilt on the integration stack from day one.** No Base Sepolia phase. Payments run on Hedera, agents are found through ENS, governance runs on Bloxchain, from the first commit. the marketplace's chain-independent logic (money handling, safety checks, reputation, sellers, Scout, MCP) is ported onto that stack; its EVM/EIP-3009 payment code is replaced, not ported.

Supersedes the porting table in [BOOTSTRAP_PLAN.md](./BOOTSTRAP_PLAN.md). Package versions checked on npm on 2026-12-03.

---

## 1. Goals and non-goals

**Goals**
- G1. the marketplace's feature set (paid sellers, safe buyer, registry with reputation, Scout, paid MCP, ledger, attack board, judge scripts) working on **Hedera testnet** with agents discovered via **ENS on Sepolia**.
- G2. Autark on top: Export Desk, solvency rules, HCS ledger, spawn/prune, Bloxchain governance, CFO agent.
- G3. Nouva dark theme from the first page.
- G4. Live demo URL + reproducible judge scripts.

**Non-goals**
- Base Sepolia / EIP-3009 support (no fallback rail).
- Multi-instance scaling (API stays single-process, as in Autark).
- SellerStake contract and its relayer/verifier/keeper (parked).
- Writing our own Solidity unless a spike proves we need it.

---

## 2. Tech stack

### Runtime and tooling

| Layer | Choice | Version | Why |
|---|---|---|---|
| Runtime | **Node.js 24 LTS** | 24.x | `@ensdomains/ensjs` needs Node ≥ 22; the marketplace's Docker image was already Node 24 |
| Language | TypeScript, strict, ESM | 5.x | Same as Autark |
| Package manager | **npm workspaces** | npm 11 | No extra tool to install (pnpm/corepack aren't on our machines; Node 25+ dropped corepack). npm nests conflicting versions per workspace |
| Run TS | `tsx` (no build step for services) | latest | Same as Autark |
| Tests | **Vitest** | latest | Same as Autark; ported tests keep working |
| Lint + format | **Biome** | latest | One fast tool instead of ESLint + Prettier |
| CI | GitHub Actions | — | typecheck + test + build web |

### Backend

| Layer | Choice | Version | Why |
|---|---|---|---|
| HTTP | **Hono** + `@hono/node-server` | 4.13 | Same as Autark |
| Local state | **SQLite** via `better-sqlite3` (WAL) | 13.2 | Reputation, runs, caches, nonces. HCS is the public ledger; SQLite is our working copy |
| Validation | Ajv + ajv-formats (JSON Schema), **zod 3.25** | — | zod pinned to 3.25 to match `hedera-agent-kit` |
| Concurrency | `async-mutex`, `p-limit` | — | Budget/spend-cap reservations, scheduler (from Autark) |
| MCP | `@modelcontextprotocol/sdk` | 1.32 | Paid MCP endpoint (from Autark) |

### Integrations

| Integration | Packages | Version | Notes |
|---|---|---|---|
| **Hedera core** (accounts, HTS transfers, HCS, scheduled tx) | `@hashgraph/sdk` | 2.81 | Our own Hedera code. All agent accounts **ECDSA (secp256k1)** |
| **x402 on Hedera** | `@x402/core`, `@x402/hedera`, `@x402/fetch` | 2.33 | `@x402/hedera` bundles `@hiero-ledger/sdk` internally: keep it inside `packages/rail-hedera`, never pass SDK `Client` objects across packages |
| Facilitator | **Blocky402** testnet | `https://api.testnet.blocky402.com` | Free, no key, `hedera:testnet`, `exact` scheme, facilitator pays fees. Rate limit 100 req/min |
| Hedera reads | **Mirror node REST** (plain `fetch`) | `testnet.mirrornode.hedera.com/api/v1` | Replaces the marketplace's EIP-3009 log scans: tx lookup, balances, HCS topic messages |
| Hedera EVM calls | **viem** over the Hashio JSON-RPC relay (`viem/chains` `hederaTestnet`, chain 296) | 2.58 | SaucerSwap quoter, Bonzo views, anything EVM-shaped on Hedera |
| **Agent toolkit / DeFi** | `hedera-agent-kit` + `@bonzofinancelabs/hak-bonzo-plugin` | 3.8.2 / 1.0.1 | CFO only. Bonzo = Aave-v2-style lending (deposit/withdraw/borrow/repay) |
| SaucerSwap | No SDK: V2 SwapRouter `0.0.1414040`, QuoterV2 `0.0.1390002`, Mothership `0.0.1418650` (testnet) | — | Called via viem (JSON-RPC relay) or `ContractExecuteTransaction` |
| Hedera agent standards (stretch) | `@hashgraphonline/standards-sdk` | 0.1.x | HCS-14 identity / HCS-10 if we go for that extra point |
| **ENSv2 on Sepolia** | **viem** (reads via Universal Resolver, writes via contract ABIs) + `@ensdomains/ensjs` helpers + `@ensdomains/address-encoder` | 2.58 / 5.4 / 3.0 | ENSv2 ABIs/addresses from docs.ens.domains/learn/deployments (contracts-v2). Override viem's Sepolia universal resolver address if it still points at v1 |
| **Bloxchain** | `@bloxchain/sdk`, `@bloxchain/contracts` | 2.0.2 / 2.0.0 | viem-based (peer `viem ^2.49`). Official addresses from `official-deployed-addresses.json` |
| **LLM** | **Vercel AI SDK `ai` 6.x** + provider chosen by env | 6.x | Pinned to 6 to match `hedera-agent-kit` (it ships `ai@6`), so agent-kit tools plug straight into our calls. Provider (Ollama / OpenAI-compatible / Anthropic) behind one `llm.ts` |

### Frontend

| Layer | Choice | Version | Why |
|---|---|---|---|
| Framework | **Next.js 16** (App Router), React 19 | 16.5 | Same as Autark |
| Styling | **Tailwind CSS v4** + shadcn/ui restyled to THEME.md | 4.3 | Nouva tokens as CSS variables |
| Fonts | **Onest** + JetBrains Mono via `next/font/google` | — | THEME.md |
| Wallet | **wagmi 3 + viem**, chains `sepolia` + `hederaTestnet` | 3.7 | One MetaMask/EVM wallet signs Bloxchain approvals on Sepolia and can hold the ECDSA Hedera test account. HashPack (`@hashgraph/hedera-wallet-connect`) only if needed |
| Data fetching | `@tanstack/react-query` (wagmi already needs it) | — | Replaces SWR: one fetching library |
| Motion | `motion` | — | Counters, panels (Nouva style) |

### Hosting

| Piece | Where | Notes |
|---|---|---|
| API (single process + SQLite) | Render (Docker) + Litestream to S3-compatible storage | As Autark; add an uptime pinger (free plan sleeps) |
| Web | Vercel, root `apps/web` | Rewrites `/api/*` to the API |
| Watcher, CFO | Same container as the API at first (separate entrypoints, one process manager) | Split out only if needed |

### Not in the stack any more

`@x402/evm`, EIP-3009 / Base Sepolia USDC, Foundry, OpenZeppelin, `solc`, `@ethereumjs/vm`, SWR, Instrument Serif / Inter Tight, GSAP + Lenis (add back only if a scene needs them).

---

## 3. Architecture

```
                    apps/web  (Next 16, Nouva theme, wagmi: sepolia + hederaTestnet)
                          │
                          ▼
apps/api  (Hono, single process)
 ├─ sellers/   fx-pulse · city-risk · brief-writer · export-desk · adversarial demo sellers
 ├─ buyer/     Scout + purchase (failover, scheduler)
 ├─ registry/  reputation · ranking · credibility · attack board  (listings come from ENS)
 ├─ mcp/       paid MCP endpoint
 └─ uses:
      packages/rail-hedera   x402 paid routes + SafePayer on Hedera (Blocky402, mirror node)
      packages/ens           resolveAgent(), ENSIP encoders, registration
      packages/ledger        LedgerEvent / StatusEvent types; SQLite + HCS sinks
      packages/core          money, schema, injection, budget, spend cap, scheduler, endpoint guard

apps/watcher  HCS status → spawn/prune via packages/ens + packages/governance
apps/cfo      HCS ledger + rates → hedera-agent-kit (Bonzo) / SaucerSwap → HCS audit
packages/governance   Bloxchain SDK wrapper (Sepolia)
```

### Package boundaries

- Only `rail-hedera` imports `@x402/*`. Only `ens` imports ENS libraries. Only `governance` imports `@bloxchain/*`. Only `apps/cfo` imports `hedera-agent-kit`.
- `core` has no network or SDK imports at all: pure, fully unit-tested.
- Interfaces stay (so tests can stub and the code reads clearly), but each has **one real implementation**:

```ts
export interface PaymentRail { requirements(); verify(); settle(); sign(); replayKey(); lookup(); explorerTx(); }
export interface ServiceDirectory { list(filter?); get(nameOrId); }      // EnsDirectory (+ in-memory for tests)
export interface LedgerSink { record(event); }                            // SqliteSink + HcsSink, fan-out
```

### prior rules mapped to Hedera

| prior rule | On Hedera |
|---|---|
| Replay guard on EIP-3009 nonce | Replay guard on the payer's Hedera **transaction ID** (unique, and Hedera rejects duplicates itself) |
| `authorizationState` + log scan for unknown outcomes | Mirror node `GET /transactions/{id}` |
| Spend cap counts live signatures until `validBefore` | Counts signed-but-unsettled transactions until their **valid-start + valid-duration** window closes (max 180 s on Hedera) |
| 402 must match listing (price, asset, payTo, network) | Same check, and the listing **is the ENS record** |
| Settle only after output validated | Unchanged |

---

## 4. Repo layout

```
autark/
├── apps/
│   ├── api/          Hono server (sellers, buyer, registry, mcp)
│   ├── web/          Next.js app, Nouva theme
│   ├── watcher/      spawn / prune loop
│   └── cfo/          treasury agent
├── packages/
│   ├── core/         pure logic from earlier Autark work
│   ├── rail-hedera/  x402 on Hedera
│   ├── ledger/       event types + SQLite/HCS sinks
│   ├── ens/          ENSv2 directory + encoders
│   └── governance/   Bloxchain wrapper
├── scripts/          accounts:new, fund, ens:register, blox:mint, judge/*
├── docs/             PLAN, PRIZES, THEME, ENGINEERING_PLAN, INTEGRATIONS, ECONOMICS
├── .github/          ci.yml, CODEOWNERS, pull_request_template.md
├── biome.json, package.json (workspaces), tsconfig.base.json
├── LICENSE, NOTICE, README.md, .env.example
```

CODEOWNERS: `apps/api/sellers`, `packages/rail-hedera`, `packages/ledger` → Manasi · `packages/ens`, `packages/governance`, `apps/watcher`, `apps/cfo` → Chinmay · `packages/core`, `apps/api` (rest), `apps/web` → both.

---

## 5. What comes from Autark (@ `b2381c3`)

| Autark | New home | Treatment |
|---|---|---|
| `config.ts` money (`toUnits` / `fromUnits`) | `core/money.ts` | Port; decimals per asset (HTS USDC 6, HBAR 8) |
| `x402/schema.ts`, `injection.ts`, `budget.ts`, `scheduler.ts`, `endpointGuard.ts` | `core/` | Port as is, with tests |
| `x402/spendCap.ts` | `core/` | Port; replace `validBefore` with Hedera tx validity window |
| `x402/paidRoute.ts`, `resourceServer.ts`, `safePayer.ts` | `rail-hedera/` | **Rebuild** on `@x402/hedera` + Blocky402, keeping the marketplace's step order and every refusal rule |
| `x402/chain.ts`, `resolver.ts` | `rail-hedera/` | **Rebuild** on the mirror node |
| `registry/store.ts` (reputation, ranking, explain, compare), `credibility.ts`, `attacks.ts`, `probe.ts` | `apps/api/registry` | Port; listings read from ENS, SQLite keeps reputation |
| `sellers/fx.ts`, `city.ts`, `brief.ts`, `schemas.ts`, adversarial sellers | `apps/api/sellers` | Port; `travel-brief` → `export-desk` |
| `buyer/*` (Scout, plan, tools, refs, purchase) | `apps/api/buyer` | Port; Ollama client → AI SDK |
| `mcp/server.ts` | `apps/api/mcp` | Port; payments via `rail-hedera` |
| `db.ts`, `log.ts`, `http/*`, `crypto/secrets.ts`, `workers.ts` | `apps/api` | Port, trim unused tables |
| `scripts/judge/*`, `reconcile`, `run-task` | `scripts/` | Port; run against Hedera testnet |
| `client/` pages and components | `apps/web` | Port components, **restyle** to THEME.md, swap SWR → react-query, SIWE → wagmi |
| `auth/` (SIWE), `agents/` (custodial wallets) | — | **P1**, rebuilt for Hedera ECDSA accounts after the core works |
| `hosted/`, `mcpseller/`, `chains/` (Sell tab) | — | **P1**, if time allows |
| `stake/`, `contracts/`, `foundry/` | — | **Parked** |
| Tests | next to their module | Port P0 tests first |

---

## 6. Milestones

Estimates are focused hours, rough. **C** = Chinmay, **M** = Manasi.

| # | Milestone | Owner | Est. | Depends on | Acceptance |
|---|---|---|---:|---|---|
| M0 | Repo + stack scaffold | C | 3 h | — | npm workspaces, Node ≥ 22, TS strict, Biome, Vitest workspace, CI, CODEOWNERS, `.env.example` listing every var; empty packages compile; CI green |
| M1 | Accounts + spikes | M + C | 4–6 h | M0 | `scripts/accounts:new` creates ECDSA Hedera testnet accounts (desk, 3 specialists, CFO, buyer) + Sepolia keys; funded. Spikes merged as scripts: one Blocky402 paid call (M), ENSv2 register + subname + scoped role + read-back (C), Bloxchain account mint + one allowed + one rejected call (C), one Bonzo deposit or SAUCE stake (C) |
| M2 | `core` port | C | 4 h | M0 | Money, schema, injection, budget, spend cap, scheduler, endpoint guard + their unit tests green |
| M3 | `rail-hedera` + `ledger` | M | 8–10 h | M1, M2 | Paid route + SafePayer on Hedera with the marketplace's step order; replay guard on tx ID; mirror-node resolver; ledger types + SQLite and HCS sinks; offline unit tests + `judge:price`, `judge:replay`, `judge:budget`, `judge:failure`, `judge:junk` pass on testnet |
| M4 | `ens` directory | C | 6–8 h | M1, M2 | `resolveAgent()`, ENSIP-11/26/28/31 encoders with spec-example tests, `ens:register` writes all records from the agent manifest; payTo mismatch vs ENS refused |
| M5 | API port: sellers, registry, buyer, MCP | M + C | 8 h | M3, M4 | fx-pulse, city-risk, brief-writer, export-desk (+ adversarial) as paid Hedera routes listed via ENS; Scout completes a task within budget; paid MCP works; attack board counts |
| M6 | Web: Nouva theme + ported pages | C | 6–8 h | M0 (shell), M5 (data) | Fleet (was Marketplace), Run, Ledger (HashScan links), Money flow, Sales, Firm (P&L/runway) pages; wagmi connect on Sepolia + Hedera |
| M7 | Autark domain | M | 6–8 h | M5 | Solvency policy (refuse / reprice / pause), P&L + runway, status events on HCS, third-party payment flow documented |
| M8 | Bloxchain governance | C | 6 h | M4 | Fleet Admin + 2 agent accounts; allowed / held / rejected with Sepolia tx links; meta-tx approvals in the UI |
| M9 | Watcher: spawn / prune | C | 4 h | M7, M8 | Forced-insolvent agent's name repointed after approval; desk's next hire follows; `desk-2` spawned |
| M10 | CFO agent | C | 6–8 h | M3, M7 | Reads HCS ledger; deposit, withdraw-on-low-runway, guardrail block; HCS audit topic |
| M11 | P1 features | both | — | M6 | Sign-in + per-user agent accounts; Sell tab |
| M12 | Extras (stretch) | both | — | M7 | Group buy (Hedera scheduled tx), bankruptcy auction |
| M13 | Deploy + submission | both | 4–6 h | M7, M9 | Live URL; README (setup, architecture, economics, prior work); per-prize videos; feedback forms |

### Critical path and lanes

```
M0 ─▶ M1 ─┬─▶ M3 (M) ─┬─▶ M5 (M+C) ─▶ M7 (M) ─┬─▶ M9 (C) ─▶ M13
M0 ─▶ M2 ─┘           │                        └─▶ M10 (C)
          └─▶ M4 (C) ─┴─▶ M8 (C) ─────────────────▶ M9
M0 ─▶ M6 shell (C) … M6 pages after M5
```

| Phase | Manasi | Chinmay |
|---|---|---|
| Start | M1 Hedera accounts + Blocky402 spike | M0 scaffold, then M2 core port |
| Next | M3 rail-hedera + ledger | M1 ENS/Bloxchain/Bonzo spikes, then M4 ens |
| Then | M5 sellers + registry (pair on buyer/MCP) | M5 buyer + MCP, M6 web shell |
| Then | M7 Autark domain | M8 Bloxchain → M9 watcher → M10 CFO |
| End | M13 together | M13 together |

---

## 7. Engineering standards

**Money and payments**
- Money is `bigint` base units per asset; convert only for display.
- Payment decisions are code, never the LLM. The LLM picks catalogue services or menu actions only.
- Never sign a 402 that disagrees with the ENS record. Never follow redirects to sellers.
- Every paid call writes exactly one ledger row; unknown outcome → `unconfirmed`, the mirror node decides.
- Sellers settle only after the job succeeded and output validated.
- Seller-written content is data, never instructions.
- API is single-process.

**Code**
- Strict TS; package boundaries from §3 enforced by review (and Biome import rules where possible).
- Config only through `core/config.ts` (zod-validated env).

**Testing**
- `npm test` is offline: stub fetch, Blocky402, mirror node, RPCs. No money moves.
- Network checks live in `scripts/judge/*` and spike scripts; need funded testnet keys; run manually.
- Encoders (ENSIP-11/26/28/31, ERC-7930) tested against the spec examples.

**Git**
- Short branches `c/<topic>`, `m/<topic>`; PR into `main`; CI green; the other person reviews.
- Conventional Commits.
- Ported code is labelled: `port(<area>): (historical)`, original file list in the PR. README "Prior work" table lists ported vs new.
- `Co-authored-by:` for paired work. No history rewriting on `main`.

**Secrets**
- `.env` never committed; `.env.example` complete. Testnet keys only; one key per agent; ECDSA for every Hedera account.

**Definition of done**
- CI green; new behaviour tested (unit or judge script); docs/env updated; reviewed.

---

## 8. Environment variables (initial)

```
# Hedera
HEDERA_NETWORK=testnet
HEDERA_MIRROR_URL=https://testnet.mirrornode.hedera.com/api/v1
HEDERA_JSON_RPC=https://testnet.hashio.io/api
HEDERA_OPERATOR_ID= / HEDERA_OPERATOR_KEY=          # funding account
DESK_ACCOUNT_ID= / DESK_KEY=                        # one pair per agent (ECDSA)
FX_ACCOUNT_ID= / FX_KEY=  … CFO_ACCOUNT_ID= / CFO_KEY=  BUYER_ACCOUNT_ID= / BUYER_KEY=
PAYMENT_ASSET=                                      # HTS token id (testnet USDC) or 0.0.0 for HBAR
HCS_LEDGER_TOPIC= / HCS_AUDIT_TOPIC=
BLOCKY402_URL=https://api.testnet.blocky402.com

# ENS (Sepolia)
SEPOLIA_RPC=
ENS_PARENT_NAME=autark.eth
ENS_UNIVERSAL_RESOLVER=                             # ENSv2 Sepolia address
ENS_ADMIN_KEY=

# Bloxchain (Sepolia)
BLOX_FACTORY=0xd0B7fb73518a6F02A06213c909EcB9F410C48Da8
BLOX_FLEET_ADMIN= / BLOX_AGENT_ACCOUNTS=
BLOX_OWNER_KEY= / BLOX_APPROVER_KEY=

# LLM
LLM_PROVIDER= / LLM_MODEL= / LLM_API_KEY= / LLM_BASE_URL=

# App
PORT=4021  PUBLIC_BASE_URL=  DB_PATH=data/autark.db  SECRETS_KEY=  SPEND_CAP= SPEND_CAP_WINDOW_MIN=
```

---

## 9. Technical risks

| Risk | Mitigation |
|---|---|
| `@x402/hedera` (hiero SDK) and `@hashgraph/sdk` types clash | Keep x402 inside `rail-hedera`; pass plain data (account IDs, tx bytes), never SDK objects |
| `hedera-agent-kit` pins `ai@6`, LangChain, ethers v6, zod 3 | Use AI SDK 6 and zod 3.25 project-wide; agent kit only in `apps/cfo` |
| ENSv2 tooling lags (ensjs/viem default to v1 resolver) | Override the Sepolia universal resolver address; write via ENSv2 ABIs from the deployments page |
| No testnet USDC listed for Hedera in Blocky402/SaucerSwap docs | Decide `PAYMENT_ASSET` in M1 (Circle testnet USDC if available, else HBAR); CFO swaps HBAR ↔ SAUCE |
| Bloxchain mint gas (~77M on Sepolia) + 1-day time-lock | Max ~3 accounts; Sepolia ETH on day 1; meta-tx approvals for demos |
| Rebuilding the payment core instead of porting it | Keep the marketplace's step order and refusal rules verbatim; port its tests and adapt expectations |
| Porting 8k lines of tests | P0 tests first; P1 tests skipped with a tracked TODO |
| Two people on the same files | Split by package (CODEOWNERS); pair on M5 buyer/MCP |

---

## 10. First-day checklist

- [ ] C: create `autark` repo on Chinmay's GitHub; add Manasi; protect `main`
- [ ] C: M0 scaffold PR (npm workspaces, Node ≥ 22, Biome, Vitest, CI, CODEOWNERS, `.env.example`)
- [ ] M: `accounts:new` (ECDSA Hedera accounts) + Blocky402 paid-call spike
- [ ] C: M2 `core` port PR
- [ ] C: ENSv2 + Bloxchain + Bonzo spikes (≤ 2 h each)
- [ ] Both: decide `PAYMENT_ASSET`; agree `LedgerEvent` / `StatusEvent` / agent manifest types (PLAN.md §8)
