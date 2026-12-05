# Handoff: Manasi

Hi Manasi. This is everything you need to pick up your part of Autark. Chinmay owns the repo; you're a collaborator.

- **Repo:** https://github.com/ChinmayNakwa/AI4LIFE (working name, will be renamed)
- **Your area:** everything Hedera. Today: the marketplace's payment layer, sellers, registry and their UI pages, rebuilt on Hedera. Tomorrow: the Hedera **Most Profitable Agent** prize work.
- **Chinmay's area:** repo scaffold, API plumbing, Scout, MCP, sign-in, Sell tab, web foundation/theme, and tomorrow ENS + Bloxchain + CFO.

---

## 1. Read first (10 minutes)

| Doc | Why |
|---|---|
| [PLAN.md](./PLAN.md) | What Autark is, prizes, who does what |
| [TODAY_PLAN.md](./TODAY_PLAN.md) | Today's scope, the split, task order |
| [ENGINEERING_PLAN.md](./ENGINEERING_PLAN.md) | Stack (§2), architecture and package boundaries (§3), standards (§7), env (§8) |
| [THEME.md](./THEME.md) | Nouva dark theme for the pages you build |
| [PRIZES.md](./PRIZES.md) | Hedera Most Profitable requirements (your prize) |
| Autark `REBUILD_SPEC.md` | Exact behaviour of the code you're porting (§7 paid route, §8 SafePayer, §9 chain/resolver, §10 registry, §11 sellers) |

---

## 2. The idea in 30 seconds

**Autark: agents that run like tiny export firms.** An Export Desk agent sells a quote-pack (destination risk + live FX + bilingual brief) over x402, hires specialist agents for the parts, pays its own costs, publishes its books on Hedera, and can go bankrupt. Your Hedera work is the money side: payments, books, solvency, real revenue from other teams.

---

## 2b. The repo as built (read before coding)

What's already on `main`: npm workspaces, `apps/api` with config, SQLite schema, HTTP middleware, secrets, the LLM client, an app factory and a minimal server (62 tests, typecheck clean). Chinmay's Scout / MCP / sign-in / Sell tab / web code is being written locally and lands as PRs.

**Layout today.** To keep porting fast, `apps/api/src` mirrors the marketplace's folders: your code goes in `apps/api/src/x402`, `src/registry`, `src/sellers`, `src/agents`, and `apps/api/scripts`. Extracting `packages/core` / `packages/rail-hedera` happens tomorrow, once the CFO and watcher need them. (ENGINEERING_PLAN §4 is the target layout.)

**Names Chinmay's code imports from your modules.** Keep these exports (same names and call shapes as Autark) so both sides plug together. Hedera changes what's inside, not the names:

| Module | Exports used by Scout / MCP / Sell tab / sign-in |
|---|---|
| `x402/safePayer.ts` | `SafePayer` (`new SafePayer(privateKey, cap?)`, `.address`, `.call(service, input, { budget, runId?, timeoutMs?, onPhase? })` → `CallResult { status, ok, data?, txHash?, asked?, paid, reason?, latencyMs, ledgerId }`, `.sign()`, `.signWithdrawal()`), `CallPhase`, `OnCallPhase`, `CallResult`, `checkAgainstListing`, `buildRequest` |
| `x402/paidRoute.ts` | `paidRoute(opts)`, `ServiceError`, `replayGuard`, `nonceKey(payload)` |
| `x402/resourceServer.ts` | `getResourceServer()` (the MCP endpoint registers paid tools on it) |
| `x402/budget.ts`, `scheduler.ts`, `spendCap.ts`, `schema.ts`, `injection.ts`, `endpointGuard.ts` | `BudgetLedger`, `scheduler` + `QueueInfo` / `Slot`, `spendCap` / `capForWallet`, `validate` / `validateInput` / `hasRiskyPattern` / `RISKY_PATTERN`, `findInjection`, `endpointBlockedReason` |
| `registry/store.ts` | `Service`, `ServiceWithReputation`, `ToolAccess`, `CATEGORIES`, `Category`, `RegistryError`, `MAX_LISTINGS_PER_WALLET`, `getService`, `listServices`, `searchServices`, `listByOwner`, `registerForWallet`, `deleteService`, `reputationFor`, `addSale`, `agentMayPick`, `blindMayPick`, `slug`, `walletOwner` |
| `registry/probe.ts` | `verifyService`, `endpointBlockedReason` |
| `sellers/index.ts`, `sellers/brief.ts` | `activeSellerDefs`, `BRIEF_ID`, `briefOutput` |
| `agents/wallet.ts`, `agents/llm.ts` | `ensureAgentWallet`, `getAgentPayer`, `AgentWalletError`, `usdcBalance` (rename to `assetBalance` is fine; tell Chinmay), `resolvePlannerLlm` |

`txHash` in `CallResult` and the ledger simply holds the Hedera transaction id on Hedera.

**Config** (`apps/api/src/config.ts`, already Hedera-shaped): `NETWORK` (`PAYMENT_NETWORK`, default `hedera:testnet`), `ASSET` (`PAYMENT_ASSET`, HTS token id or `0.0.0`), `ASSET_DECIMALS`, `ASSET_SYMBOL`, `EXPLORER_TX` (HashScan), `MAX_PRICE_UNITS`, `toUnits` / `fromUnits`, `config.facilitatorUrl` (Blocky402), `config.hedera.{mirrorUrl, jsonRpcUrl, operatorId, operatorKey}`, `config.buyerPrivateKey` + `config.buyerAccountId`, `config.payTo.*`, `config.travelBriefKey` + `travelBriefAccountId`. `USDC_ADDRESS` / `USDC_DECIMALS` / `USDC_EIP712` / `config.rpcUrl` are deprecated aliases so the marketplace's code compiles while you move it; delete them when the Hedera rail lands. Add any new env var to `.env.example`.

**LLM:** `llm.ts` keeps the marketplace's `chat()` / `chatWith()` API but runs on the Vercel AI SDK (OpenAI-compatible). In tests, the marketplace's `/api/chat` stubs become `stubLlm(...)` from `tests/llmMock.ts` (OpenAI `/chat/completions` format).

**Tests:** `apps/api/vitest.config.ts` fixes `PAYMENT_NETWORK=hedera:testnet`, `PAYMENT_ASSET=0.0.429274`, 6 decimals, so ported money tests keep the marketplace's numbers. the marketplace's `tests/helpers.ts` (fake 402s with EIP-3009 extras) needs a Hedera version: that's yours.

**Database:** `db.ts` is the marketplace's schema as is. The `ledger` / `nonces` / `withdrawals` columns for EIP-3009 (`auth_from`, `auth_nonce`, `valid_before`, `signed_at`) are yours to adapt for Hedera transaction ids and validity windows; add a migration in the same style.

**Other renames:** cookie `autark_session` (constant `SESSION_COOKIE` now lives in `http/cors.ts`), proxy headers `x-autark-proxy` / `x-autark-client-ip`, DB file `data/autark.db`. Built-in listings still use `owner = 'autark'`; rename to `'autark'` in your registry PR if you like (tell Chinmay, the Sell tab reads it).

## 3. Your tasks today

Order matters: M3 and M1 unblock everyone. Line counts are the marketplace's, for scale. Your share is ≈ 32% of today's code.

### M3: accounts + payment asset (first hour)
- `scripts/accounts.ts` (`npm run accounts:new -w @autark/api`): create **ECDSA (secp256k1)** Hedera testnet accounts for the buyer and each seller; write IDs + keys into `.env`. **ECDSA, not Ed25519**: tomorrow's ENS work needs EVM-style signatures from these accounts.
- Simple creation: generate an ECDSA key, send HBAR from the operator account to its EVM alias (auto-creates the account), or use `AccountCreateTransaction` with `setECDSAKeyWithAlias`.
- `npm run balances -w @autark/api`.
- **Decide `PAYMENT_ASSET`**: testnet USDC as an HTS token if you can get it (check Circle's testnet faucet for Hedera), otherwise HBAR (`0.0.0`). Every account must be **associated** with the token before it can receive it. Tell Chinmay which one.

### M1: `packages/core` (port as is)
- From Autark `src/x402`: `budget.ts`, `schema.ts`, `injection.ts`, `endpointGuard.ts`, `scheduler.ts`, `spendCap.ts`, plus `config.ts` money helpers → `core/money.ts`.
- Money stays `bigint` base units; decimals come from the asset (HTS USDC 6, HBAR 8 tinybars).
- Define the `PaymentRail` interface here (draft in ENGINEERING_PLAN §3). Chinmay codes Scout/MCP against it with a fake rail until yours lands.
- Port the matching unit tests (`budget`, `schema`, `injection`, `scheduler`, `spendCap`, `priceCheck`).

### M2: `packages/rail-hedera` (the big one)
Rebuild the marketplace's paid route and SafePayer on `@x402/hedera` + Blocky402. **Keep the marketplace's step order and every refusal rule** (spec §7 and §8); only the chain mechanics change.

| Autark | Hedera version |
|---|---|
| EIP-3009 `transferWithAuthorization` | Payer signs a Hedera `TransferTransaction`; facilitator is fee payer and submits it |
| Replay key `from:nonce` | Payer's **transaction ID** (Hedera also rejects duplicates itself) |
| `authorizationState` + `AuthorizationUsed` log scan | Mirror node `GET /api/v1/transactions/{txId}` |
| Spend cap counts live signatures until `validBefore` | Count signed-but-unsettled tx until valid-start + valid-duration (≤ 180 s) |
| 402 check: scheme, network, asset, payTo, amount ≤ listed, timeout | Same; network `hedera:testnet`, asset = HTS token ID or `0.0.0` |
| BaseScan links | HashScan: `https://hashscan.io/testnet/transaction/{txId}` |

Blocky402 testnet: `https://api.testnet.blocky402.com`, free, no API key, 100 req/min per IP. `/supported` tells you the fee-payer account. Example requirements from their docs: `{ scheme: "exact", network: "hedera:testnet", asset: "0.0.0", amount: "100000", extra: { feePayer } }`.

Package rule: `@x402/hedera` bundles its own `@hiero-ledger/sdk`. Keep it inside `rail-hedera` and only pass plain data (IDs, bytes, strings) out, never SDK objects.

Done when: one paid call to a test route settles on Hedera testnet, the ledger row has the tx ID and a working HashScan link, and the offline unit tests pass (stub Blocky402 and the mirror node).

### M4: sellers (`apps/api/sellers`)
Port all of `src/sellers`: shelf-scraper, fx-rates, city-info, hindi-summary, sentiment, travel-brief (agent chain that hires others from its own account), and the 4 adversarial sellers (overcharge, wrong payTo, junk output, prompt injection). LLM calls go through Chinmay's `llm.ts` (AI SDK 6).

### M5: registry (`apps/api/registry`)
Port `src/registry`: listing schema, probe, reputation (half-life, self-paid exclusion), `rankCompare` + `explainRank` (keep them in sync, test included), compare endpoint, credibility (payTo proof now signed by the ECDSA Hedera key), attack board. Listings live in SQLite behind the `ServiceDirectory` interface today; ENS replaces the source tomorrow.

### M6: judge scripts on Hedera
`judge:price`, `judge:replay`, `judge:budget`, `judge:failure`, `judge:junk`, plus `reconcile` (paid ledger rows = transfers out of the buyer account, checked via mirror node).

### M7: your UI pages (Nouva theme)
Chinmay ships the theme foundation (tokens, fonts, `ui/` components, site header, shared `lib/api` and `lib/types`) first; build on it.
- **Marketplace:** service cards, filters, search, compare dashboard, charts, credibility badge
- **Ledger:** stats + table with HashScan links
- **Sales**, **Money flow** pages
- **Agent wallet card** + spend-cap bar

### M8: per-user agent accounts + withdraw (lowest priority)
Port `src/agents`: server-side ECDSA Hedera account per signed-in user (key encrypted with `SECRETS_KEY`), balance, spend cap, fee-free withdraw to the user (agent account pays the user through an x402 payment, facilitator covers the fee, same trick as Autark).

---

## 4. Interfaces between us

| Thing | Owner | Used by |
|---|---|---|
| `PaymentRail` interface + `rail-hedera` | You | Scout, MCP, sellers, chains (Chinmay) |
| `core` (money, budget, spend cap, schema, injection, scheduler) | You port, both use | Everything |
| `llm.ts` (AI SDK 6) | Chinmay | Your LLM sellers |
| `db.ts`, server, middleware, config | Chinmay | Your routes |
| Web foundation (theme, `ui/`, `lib/api`, `lib/types`) | Chinmay | Your pages |
| `ServiceDirectory` interface (SQLite today) | You (registry) | Scout, desk; ENS impl tomorrow (Chinmay) |

Agree on any shared type change in a small PR first, then build on it.

---

## 5. Tomorrow: Hedera Most Profitable Agent

Your prize. Full terms in PRIZES.md; plan in PLAN.md §3–4.

**Qualification checklist**
- [ ] Agent has its own Hedera account that earns and spends
- [ ] ≥ 1 payment received for work, ≥ 1 payment for its own inputs
- [ ] Revenue + cost ledger for the demo period, txs on HashScan
- [ ] Revenue from **other teams**, not our wallets (our CFO paying the desk doesn't count)
- [ ] Public repo; README with setup, architecture, economic model
- [ ] Video ≤ 5 min showing earning and spending

**Extra points to aim for:** ledger on HCS, earning from other teams' agents, discoverable via a directory/MCP, ERC-8004 or HCS-14 identity, mainnet revenue (stretch).

**What you'll build**
1. **Export Desk** from `travel-brief`: sells the quote-pack, hires FX / City Risk / Brief Writer, keeps the margin.
2. **HCS ledger:** a topic; every revenue/cost event published as a message. Draft event shapes (agree with Chinmay before coding; his watcher and CFO read them):
   ```
   LedgerEvent { v:1, ts, agent, kind: "revenue"|"cogs"|"inference"|"transfer", amountUnits, asset, counterparty, txId, jobId }
   StatusEvent { v:1, ts, agent, kind:"status", status:"active"|"paused"|"insolvent", runwayHours, balanceUnits }
   ```
3. **Solvency rules:** never take a job whose expected cost > price; runway < 6 h → raise price 20% or drop low-margin SKUs; runway < 1 h → pause (402 with "paused"); publish status events.
4. **Firm page:** revenue, COGS, inference, margin, runway (Nouva floating-panel style, THEME.md §"How it maps to Autark").
5. **Third-party revenue:** line up other teams' agents to pay the desk; list the desk where other agents can find it (MCP endpoint).
6. **Inference cost:** the desk has to pay for its own model calls. Find an x402-paid inference provider run by someone else, or we drop that claim.

**From Chinmay tomorrow:** the desk will find its suppliers through ENS (`resolveAgent("fx.autark.eth")`) instead of SQLite, and must refuse any 402 whose payTo differs from the ENS record. The `ServiceDirectory` interface makes that a swap.

---

## 6. Setup

```bash
git clone <autark repo>
cd autark
npm install                            # Node >= 22
cp .env.example apps/api/.env          # fill the Hedera section
npm run accounts:new -w @autark/api    # after M3 exists
npm test && npm run typecheck
npm run dev                            # api + web
```

Testnet HBAR: https://portal.hedera.com/ · Explorer: https://hashscan.io/testnet · Mirror node: https://testnet.mirrornode.hedera.com/api/v1

---

## 7. Working agreement

- Branches `m/<topic>`, PR into `main`, CI green, Chinmay reviews (and you review his).
- Port commits: `port(<area>): (historical)`, list the source files in the PR description. New code: Conventional Commits.
- Commit from your own account as you go; pair work gets a `Co-authored-by:` trailer.
- Money is always `bigint`; payment decisions are code, never the LLM; never sign a 402 that disagrees with the listing; every paid call writes exactly one ledger row; sellers settle only after validating output.
- Testnet keys only; `.env` never committed; one key per agent.

---

## 8. Open questions for you

- [ ] `PAYMENT_ASSET`: testnet USDC (which token ID?) or HBAR
- [ ] Any blocker with `@x402/hedera` + Blocky402 (message Chinmay early; it gates Scout and MCP)
- [ ] Which other teams can we ask to pay the desk tomorrow
