# Step 1: bootstrap the Autark repo

> **Superseded in part:** we now build the marketplace core's full feature set first. See [ENGINEERING_PLAN.md](./ENGINEERING_PLAN.md) for the porting scope, layout and milestones. The history policy below still applies.

Goal: a new repo, owned by Chinmay, that Chinmay and Manasi can both start working in today. Built on the useful parts of Autark, restyled with the Nouva theme, laid out for the integrations in [PLAN_OUR_SIDE.md](./PLAN_OUR_SIDE.md).

Team: **Chinmay** (ENS, Bloxchain, CFO / Smartest DeFi) and **Manasi** (Hedera desk, x402, HCS ledger / Most Profitable).

---

## 1. History policy

- **New repo, real history.** Commits carry their real author and real time, made as the work happens. Both of us commit to it from today, so the collaboration shows on its own.
- **prior marketplace code comes in through one labelled commit**: `Import selected modules from Autark (our earlier project, ISC)`. Keep the marketplace's ISC notice in `LICENSE` / `NOTICE`.
- **README has a "Prior work" section** with a table: what came from Autark, what was changed, what's new this event. Judges can see the new work clearly.
- Pair-programmed commits use a `Co-authored-by:` trailer.
- We **don't** copy the marketplace's commit history, rewrite authors, or backdate commits.

---

## 2. Repo layout (npm workspaces)

```
autark/
├── apps/
│   ├── web/            Next.js 16 + Tailwind v4, Nouva theme (THEME.md)            Both
│   ├── desk/           Hono server: Export Desk + specialist sellers on x402       Manasi
│   ├── cfo/            Treasury agent: Bonzo / SaucerSwap, HCS audit               Chinmay
│   └── watcher/        Reads HCS status events → spawn / prune via ENS + Bloxchain Chinmay
├── packages/
│   ├── core/           Money units, schema validation, injection filter,
│   │                   budget, spend cap, scheduler, endpoint guard (from Autark) Shared
│   ├── x402-hedera/    paidRoute + SafePayer on @x402/hedera + Blocky402          Manasi
│   ├── ledger/         HCS event types (revenue/cost/status) + publish/read       Shared contract
│   ├── ens/            resolveAgent(), record encoders (ENSIP-11/25/26/28/31)    Chinmay
│   └── governance/     Bloxchain SDK wrapper: request / approve / cancel          Chinmay
├── scripts/            wallets, ens:register, blox:mint, judge-style checks
├── docs/               PRIZES.md, THEME.md, PLAN_OUR_SIDE.md, PLAN_HEDERA_SIDE.md,
│                       INTEGRATIONS.md, ECONOMICS.md
├── .github/            CI (typecheck + vitest), CODEOWNERS, PR template
├── LICENSE, NOTICE, README.md, .env.example
```

`CODEOWNERS`: `apps/desk`, `packages/x402-hedera` → Manasi; `apps/cfo`, `apps/watcher`, `packages/ens`, `packages/governance` → Chinmay; `packages/core`, `packages/ledger`, `apps/web` → both.

---

## 3. What comes from Autark

| Autark | Goes to | Treatment |
|---|---|---|
| `src/config.ts` (`toUnits` / `fromUnits`, bigint money) | `packages/core/money.ts` | Keep; make decimals per asset (USDC 6, HBAR 8 tinybars) |
| `src/x402/schema.ts` (Ajv, ReDoS guard) | `packages/core/schema.ts` | Keep as is |
| `src/x402/injection.ts` | `packages/core/injection.ts` | Keep as is |
| `src/x402/budget.ts` (BudgetLedger) | `packages/core/budget.ts` | Keep as is |
| `src/x402/spendCap.ts` | `packages/core/spendCap.ts` | Adapt: drop EIP-3009 `valid_before` logic |
| `src/x402/scheduler.ts` | `packages/core/scheduler.ts` | Keep as is |
| `src/x402/endpointGuard.ts` | `packages/core/endpointGuard.ts` | Keep as is |
| `src/x402/paidRoute.ts`, `resourceServer.ts` | `packages/x402-hedera/` | **Rewrite** for `@x402/hedera` + Blocky402; replay key = Hedera tx ID |
| `src/x402/safePayer.ts` | `packages/x402-hedera/` | **Adapt**: Hedera scheme; payTo must match the seller's **ENS** record |
| `src/x402/chain.ts`, `resolver.ts` | `packages/x402-hedera/` | **Rewrite** against the Hedera mirror node REST API |
| `src/registry/store.ts` (reputation, ranking, explain) | `apps/desk/` | Adapt: listings come from ENS, reputation stays in SQLite |
| `src/registry/credibility.ts` | `apps/desk/` | Adapt later (hiring weight) |
| `src/sellers/fx.ts`, `city.ts`, `brief.ts`, `schemas.ts` | `apps/desk/sellers/` | Adapt: FX Pulse, City Risk, Brief Writer, Export Desk |
| `src/db.ts`, `log.ts`, `http/*` | `apps/desk/` | Keep, trim tables we no longer use |
| `src/mcp/server.ts` | `apps/desk/` | Later: MCP discovery (Hedera extra point, ENSIP-26 `agent-endpoint[mcp]`) |
| Matching tests (`budget`, `spendCap`, `schema`, `injection`, `scheduler`, `priceCheck`, `reputation`, `explainRank`) | next to the ported code | Keep, update imports |
| `src/buyer/*` (Scout planner), `auth`, `agents`, `hosted`, `mcpseller`, `chains`, `stake`, `books`, `sentiment`, `client/`, `contracts/`, `foundry/`, deploy | — | **Drop.** The desk runs a fixed pipeline; UI is rebuilt in the Nouva theme |

---

## 4. Stack

- **Keep:** Node 20+, TypeScript (ESM, `tsx`, no build step), Hono, better-sqlite3, Ajv + zod, viem, vitest. Fast for us, and the ported code already uses them.
- **Add:** `@hashgraph/sdk`, `@x402/hedera`, `hedera-agent-kit` (+ Bonzo plugin), `@bloxchain/sdk` + `@bloxchain/contracts`.
- **Web:** Next.js 16, Tailwind v4, shadcn/ui restyled to THEME.md tokens, **Onest** + JetBrains Mono, dark only, SWR.

---

## 5. Integration references (become `docs/INTEGRATIONS.md`)

| Integration | Owner | Package | Status | Key refs |
|---|---|---|---|---|
| x402 on Hedera via Blocky402 | Manasi | `x402-hedera` | Testnet supported, free | blocky402.com/docs/testnet, `@x402/hedera` |
| HCS ledger + status events | Manasi writes, Chinmay reads | `ledger` | To build | Hedera docs: Consensus Service |
| Agent accounts (ECDSA keys) | Manasi | `scripts/wallets` | Decided | ECDSA required for ENSIP-28 consent |
| ENSv2 fleet on Sepolia | Chinmay | `ens` | ENSv2 live on Sepolia | docs.ens.domains/ensv2, ENSIP-11/25/26/28/31 |
| Bloxchain governed accounts | Chinmay | `governance` | Sepolia supported; selector-level rules; 1-day min time-lock; ~77M gas mint | docs.bloxchain.app, official-deployed-addresses.json |
| CFO: SaucerSwap | Chinmay | `apps/cfo` | Testnet contracts listed; no testnet USDC | V2 router `0.0.1414040`, Mothership `0.0.1418650` |
| CFO: Bonzo | Chinmay | `apps/cfo` | Testnet unconfirmed | Hedera Agent Kit Bonzo plugin |
| ERC-8004 / HCS-14 identity | Both (stretch) | `ens` + `ledger` | Later | ENSIP-25 link |

---

## 6. Order of work today

Each step ends with a check before the next one.

1. **Create repo** (Chinmay's GitHub), workspaces, tsconfig, vitest, lint, `.env.example`, CI, CODEOWNERS, README skeleton with the "Prior work" section. *Check:* `npm test` and `npm run typecheck` pass on an empty project.
2. **Import commit:** copy the "Keep" rows into `packages/core` with their tests and the ISC notice. *Check:* ported tests pass.
3. **Shared contracts:** `packages/ledger` (event types from PLAN_OUR_SIDE §5) and the agent manifest type in `packages/ens`. Both of us review this PR. *Check:* types compile, sample events validate.
4. **Web shell:** `apps/web` with the THEME.md tokens, header, empty Firm / Fleet / Governance / CFO pages. *Check:* `npm run dev:web` shows the dark Nouva-style shell.
5. **Hand-off:** Manasi branches for `x402-hedera` + `apps/desk`; Chinmay branches for `ens` spike + `governance` spike (PLAN_OUR_SIDE Phase 0). Work through PRs into `main`.

---

## 7. Still to settle

- Repo name: `autark`?
- Package manager: npm workspaces (matches Autark) unless Manasi prefers pnpm.
- Where the web app and desk get hosted (needed for the ENS live-demo rule).
