# Today (2026-12-03): marketplace parity on the new stack

**Goal for today:** every marketplace feature (except the parked stake contract) running in the new repo, on the stack from [ENGINEERING_PLAN.md](./ENGINEERING_PLAN.md) §2, in the Nouva theme from [THEME.md](./THEME.md). Payments are real x402 on **Hedera testnet** via Blocky402.

**Not today:** prize-specific work. ENS directory, Bloxchain, HCS ledger, solvency rules, Export Desk, CFO, spawn/prune all start tomorrow. Today the service directory is SQLite (as in Autark), behind the `ServiceDirectory` interface so ENS slots in tomorrow.

Manasi's handoff: [HANDOFF_MANASI.md](./HANDOFF_MANASI.md).

---

## 1. Scope

| Area | In today | Notes |
|---|---|---|
| Payment safety (budget, spend cap, 402 check, replay, injection, schema, endpoint guard, scheduler) | ✅ | Same rules, Hedera rail |
| x402 paid routes + SafePayer on Hedera | ✅ | `@x402/hedera` + Blocky402; mirror node for unknown outcomes |
| Registry: listings, probe, reputation, ranking, compare, credibility, attack board | ✅ | SQLite directory today |
| Sellers: fx, city, brief (travel-brief), hindi-summary, sentiment, scraper + 4 adversarial | ✅ | |
| Scout buyer agent (plan, tools, refs, purchase, scheduler) | ✅ | LLM via AI SDK 6 |
| Paid MCP endpoint | ✅ | |
| Ledger, sales, withdrawals, money flow | ✅ | SQLite (HCS tomorrow) |
| Sign-in + per-user agent accounts | ✅ | SIWE-style sign-in with an EVM wallet on Hedera testnet (chain 296); agent accounts are Hedera ECDSA accounts |
| Sell tab: own endpoint, hosted LLM agents, MCP server tools, agent chains | ✅ | Lowest priority today; may slip |
| Web UI: landing, Marketplace, Run, Ledger, Money flow, Sales, Sell | ✅ | Nouva theme, dark only |
| Judge scripts, reconcile, run-task, start (tunnel) | ✅ | Against Hedera testnet |
| Stake contract, relayer, verifier, keeper, watchdog, stake panel | ❌ Parked | |
| `@x402/express` interop scripts | ❌ Dropped | EVM-only |

---

## 2. The split

Measured on Autark @ `b2381c3`, non-blank lines, in-scope code only (stake, foundry and interop excluded). Tests follow their module. Real line counts after the rewrite will be smaller; the *proportion* is what we're matching.

### Manasi (≈ 5.7k of 17.7k lines ≈ **32%**)

Her marketplace areas (x402, registry, judge scripts, sellers) plus everything Hedera-shaped.

| Work | source module | Lines |
|---|---|---:|
| Payment core → `packages/core` (budget, spend cap, schema, injection, endpoint guard, scheduler) + `packages/rail-hedera` (paid route, SafePayer, resource server, mirror-node lookup, resolver) | `src/x402/*` | 1,097 |
| Registry: store, probe, reputation, ranking, explain/compare, credibility, attacks, routes | `src/registry/*` | 931 |
| Sellers (all, incl. adversarial) | `src/sellers/*` | 968 |
| Per-user agent accounts on Hedera + withdraw | `src/agents/*` | 322 |
| Scripts: `accounts:new`, balances, reconcile, judge/* | `scripts/{wallets,balances,reconcile,lib}.ts`, `scripts/judge/*` | 455 |
| UI: Marketplace page + market components (cards, filters, search, compare, charts, credibility badge) | `client/app/marketplace`, `components/market/*` | 1,082 |
| UI: Ledger, Sales, Money flow pages + tables; agent wallet card, spend-cap bar | `client/app/{ledger,sales,flow}`, `components/{ledger,sales,flow}/*`, `components/agent/{agent-wallet-card,spend-cap-bar}` | 891 |
| **Total** | | **≈ 5,746** |

### Chinmay (≈ 12.2k of 17.7k lines ≈ **68%**)

| Work | source module | Lines |
|---|---|---:|
| Repo scaffold (npm workspaces, Node ≥ 22, Biome, Vitest, CI, CODEOWNERS, `.env.example`) | new | — |
| API plumbing: config, db, llm (→ AI SDK), log, server, workers, http middleware, secrets | `src/*.ts`, `src/http`, `src/crypto` | 716 |
| Scout buyer agent | `src/buyer/*` | 1,628 |
| Paid MCP endpoint | `src/mcp/*` | 232 |
| Sign-in (SIWE-style on chain 296) | `src/auth/*` | 140 |
| Sell tab backend: hosted LLM agents, MCP sellers, agent chains | `src/{hosted,mcpseller,chains}/*` | 1,618 |
| Scripts: start (tunnel), run-task, dev seller, mcp-demo | `scripts/{start,run-task,mcp-demo}.ts`, `scripts/dev/*` | 283 |
| Web foundation: Nouva theme tokens, fonts, layout, site header/footer/info bar, shadcn `ui/`, shared lib (api, types, format, hooks, wallet → wagmi) | `client/app/{layout,globals.css}`, `components/{site,ui}/*`, `client/lib/*` | ≈ 2,400 |
| UI: landing (hero, x402 flow, live feed, attack board, metrics), Run page (task form, handshake, scheduler panel, receipts, result, log), Sell wizard + forms + my listings, auth button, planner LLM form | rest of `client/` | ≈ 5,160 |
| **Total** | | **≈ 12,180** |

**Ratio ≈ 68 / 32**, inside the 65/35–70/30 range. Each person commits their own part from their own account, so the commit history ends up with the same shape.

If one side finishes early, it takes the next unclaimed item in §4 and the split moves a little; that's fine.

---

## 3. Order and dependencies

```
C1 scaffold ─┬─▶ M1 core port + PaymentRail interface ─▶ M2 rail-hedera ─▶ M4 sellers ─▶ M5 registry ─▶ M6 judge scripts
             │          │                                      │
             │          └─▶ (C uses a fake rail until M2 lands)│
             ├─▶ C2 API plumbing ─▶ C4 Scout ─▶ C5 MCP ─▶ C7 Sell tab backend
             ├─▶ C3 web foundation (theme) ─▶ C6 landing + Run UI ─▶ C8 Sell UI
             │                        └─▶ M7 Marketplace / Ledger / Sales / Flow UI
             └─▶ M3 accounts:new + PAYMENT_ASSET decision (first hour)
```

| # | Who | Task | Done when |
|---|---|---|---|
| C1 | C | Scaffold repo, push, add Manasi | CI green on empty workspaces; Manasi can clone |
| M3 | M | `accounts:new`: ECDSA Hedera testnet accounts for buyer + each seller; fund; decide `PAYMENT_ASSET` (testnet USDC HTS token if available, else HBAR) | `npm run balances -w @autark/api` shows funded accounts |
| M1 | M | Port pure modules into `packages/core` + define `PaymentRail` | unit tests for these modules pass |
| C2 | C | API plumbing | `/healthz`, `/api/info` answer; DB migrates |
| C3 | C | Web foundation in Nouva theme | Dark shell with header, info bar, empty pages |
| M2 | M | `rail-hedera`: paid route + SafePayer + mirror-node resolver on Blocky402 | One paid call to a test route settles; HashScan link in the ledger row |
| C4 | C | Scout (AI SDK 6) | Dry run produces a quote with the fake rail; real run after M2 |
| M4 | M | Sellers | All sellers answer 402 on Hedera; adversarial ones behave as before |
| C5 | C | Paid MCP endpoint | MCP client pays for a tool on Hedera |
| M5 | M | Registry + reputation + attack board | Marketplace API returns ranked listings; compare works |
| C6 | C | Landing + Run UI | Run a task from the browser, watch payments land |
| M6 | M | Judge scripts on Hedera | price, replay, budget, failure, junk all pass |
| M7 | M | Marketplace, Ledger, Sales, Flow UI + wallet card | Pages show live data with HashScan links |
| M8 | M | Agent accounts + withdraw | Signed-in user funds and withdraws their Hedera agent account |
| C7 | C | Sign-in + Sell tab backend | Listing, LLM agent, MCP tool and chain can be created |
| C8 | C | Sell UI | Wizard works end to end |

---

## 4. If we run out of time

Cut from the bottom: C8 → C7 (Sell tab) → M8 (agent accounts) → landing animations. Everything above M6 is needed tomorrow.

---

## 5. Rules for today's commits

- Real author, real time: each of us commits our own work from our own machine and GitHub account.
- Ported code is labelled `port(<area>): (historical)` and lists the source files in the PR. New code uses normal Conventional Commits.
- Paired work: `Co-authored-by:` trailer.
- Branches `c/<topic>` / `m/<topic>`, PR into `main`, CI green, the other person reviews.
- README gets a "Prior work" table (ported vs new) as part of C1.
