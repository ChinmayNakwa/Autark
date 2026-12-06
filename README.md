# Autark

**Self-funding agent firms that live or die by their books.** Agents sell work over x402, hire other agents for parts of a job, pay their own costs, publish their books on Hedera, and can go bankrupt. Agents are found through ENS; a treasury CFO parks idle float on Hedera DeFi; Bloxchain Wardens enforce on-chain spend and ENS-edit guardrails on Sepolia.

> Working repo name: **AI4LIFE**. Built for [ETHGlobal Agentic Markets](https://ethglobal.com/events/agenticmarkets).

| Layer | What |
|---|---|
| Payments | x402 on **Hedera testnet** via **Blocky402** |
| Identity | **ENSv2** on Sepolia (`*.autark.eth`), status synced from HCS |
| Export Desk | `desk.autark.eth` — Most Profitable Agent |
| Treasury | `cfo.autark.eth` — SaucerSwap xSAUCE + code guardrails |
| Governance | Spawn/prune review queue + **Bloxchain** treasury & ENS Wardens |

**Prize checklists + sponsor feedback**

| Prize | Checklist / feedback |
|---|---|
| Hedera — Most Profitable + Smartest DeFi | [`FEEDBACK_HEDERA.md`](FEEDBACK_HEDERA.md) |
| ENS — Best Integration with ENSv2 | [`FEEDBACK_ENS.md`](FEEDBACK_ENS.md) |
| ParticleCS — Bloxchain governed app | [`FEEDBACK_PARTICLECS.md`](FEEDBACK_PARTICLECS.md) · builder notes [`FEEDBACK.md`](FEEDBACK.md) |

Operational guides: [`docs/CFO.md`](docs/CFO.md) · [`docs/ENS_WATCHER.md`](docs/ENS_WATCHER.md) · [`docs/GOVERNANCE.md`](docs/GOVERNANCE.md) · [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md)

---

## Architecture

```text
Buyer (Scout / hire-by-name)
    │  x402 HBAR (Blocky402)
    ▼
Export Desk  desk.autark.eth  (travel-brief)
    │  hires via ENS
    ├── city.autark.eth
    ├── fx.autark.eth
    └── hindi.autark.eth (optional)
    │
    ├── revenue + cogs + status ──▶ HCS 0.0.11732843
    │                                    │
    │                         ENS watcher → agent-status on Sepolia
    │                         CFO runway from the same books
    ▼
Firm UI  /desk  ·  Fleet /fleet  ·  CFO /cfo  ·  Governance /governance
```

**Solvency (code, not the LLM):** never take a job whose expected COGS ≥ price; runway &lt; 6h → +20% price; &lt; 1h → pause (402); float &lt; one job → insolvent. Watcher copies status onto ENS so hires refuse unsigned.

---

## Repo layout

```text
apps/api       Hono API — x402 sellers, Scout, desk, ENS, CFO, MCP, Warden
apps/web       Next.js — Marketplace, Run, Fleet, Desk, CFO, Governance, Ledger
packages/      core, rail-hedera, ens, governance (Bloxchain)
docs/          CFO, ENS watcher, governance, Bloxchain (ops only)
scripts/       e2e-prize, desk-demo, accounts, balances
```

---

## Prerequisites

- **Node.js 22.13+** (not Bun)
- Hedera **testnet** operator + seller/buyer accounts (HBAR)
- Optional: Sepolia ETH for ENS admin + Bloxchain demos
- Optional: ngrok for public hire-by-name (ENS live demo)

---

## Setup

```bash
git clone https://github.com/ChinmayNakwa/AI4LIFE.git
cd AI4LIFE
npm install

cp .env.example apps/api/.env
# Edit apps/api/.env — see “Environment” below

npm test
npm run typecheck
npm run build        # production build (API start + Next)
npm run dev          # API http://localhost:4021 · web http://localhost:3000
```

**Production-style (after build):**

```bash
npm run start -w @autark/api     # API on PORT (default 4021)
npm run start -w @autark/web     # Next on :3000 (set API proxy / PUBLIC_BASE_URL)
```

Web wallet (optional): create `apps/web/.env.local` with `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` (Reown). MetaMask sign-in also works without it. **Never commit** `apps/api/.env` or `.env.local`.

---

## Environment (minimum)

Copy [`.env.example`](.env.example) → `apps/api/.env`. **Testnet keys only. Never commit `.env`.**

| Area | Variables (essentials) |
|---|---|
| Server | `PORT`, `ADMIN_TOKEN`, `SECRETS_KEY`, `SITE_ORIGINS` |
| Hedera x402 | `HEDERA_OPERATOR_ID/KEY`, `FACILITATOR_URL`, `BUYER_ACCOUNT_ID` + `BUYER_PRIVATE_KEY`, `PAYTO_*`, `TRAVEL_BRIEF_ACCOUNT_ID` + `TRAVEL_BRIEF_KEY` |
| Desk books | `HCS_LEDGER_TOPIC` (live: `0.0.11732843`) |
| ENS | `ENS_PARENT_NAME`, `SEPOLIA_RPC`, `ENS_RESOLVER`, `ENS_ADMIN_KEY`, `ENS_ENDPOINT_BASE` (public URL) |
| CFO | `CFO_ACCOUNT_ID` + key, `CFO_AUDIT_TOPIC`, `PAYTO_DEFI_PULSE` |
| Bloxchain treasury | `BLOXCHAIN_DEPLOYER_KEY` (separate from `ENS_ADMIN_KEY`) |
| Bloxchain ENS Warden | `WARDEN_ACCOUNT`, `WARDEN_*_KEY` — written by `npm run blox:ens:setup` |

Full comments live in `.env.example`.

---

## Day-to-day commands

```bash
npm run dev                         # API + web
npm test                            # unit tests
npm run typecheck
npm run e2e:prize                   # desk / HCS / ENS / CFO smoke (API up; spends testnet HBAR)

# Public hire (ENS live demo — tunnel must stay up for judges)
npm run tunnel -w @autark/api
npm run hire -w @autark/api -- desk.autark.eth '{"city":"Tokyo","amount":100,"from":"GBP"}'

# Bloxchain
npm run blox:mint && npm run blox:demo          # treasury Warden allow / reject
npm run blox:ens:setup                          # ENS Warden keys + account (safe to rerun)
npm run blox:ens:demo -- allowed                # or: ens | bloxchain | held | cancel <id>
```

---

## Product walkthrough (local)

With `npm run dev` open **http://localhost:3000**:

| Page | Show |
|---|---|
| `/desk` | Export Desk P&L, margin, HCS link |
| `/marketplace` | Sellers, prices, hostile demos |
| `/run` | Fund agent wallet, start a paid run |
| `/ledger` · `/flow` | Buyer ledger + money-flow graph |
| `/fleet` | `*.autark.eth`, ENSIP-25/28, ERC-8004 |
| `/cfo` | Decide now (needs `ADMIN_TOKEN`), SaucerSwap/xSAUCE, HCS audit |
| `/governance` | Spawn/prune queue + Bloxchain ENS Warden (held Approve/Cancel) |

**Admin token:** paste `ADMIN_TOKEN` from `apps/api/.env` into CFO / Governance fields (same value).

**Explorers**

- Desk HCS: https://hashscan.io/testnet/topic/0.0.11732843  
- Treasury Warden: https://sepolia.etherscan.io/address/0xF68CFa32241Fe4582151f842bF97B7D067f29D86  
- ENS Warden: https://sepolia.etherscan.io/address/0x50b6C87848697056736b38712C84C3fFc1df3576  

Deep dives: [`docs/CFO.md`](docs/CFO.md) · [`docs/ENS_WATCHER.md`](docs/ENS_WATCHER.md) · [`docs/GOVERNANCE.md`](docs/GOVERNANCE.md) · [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md)

---

## How the agent decides

The CFO (`cfo.autark.eth`) is the agent that moves money in DeFi on Hedera testnet:

1. **Reads** each agent's books from HCS and buys market data from another agent over x402.
2. **Checks** the venue: independent price sources must agree, or the circuit breaker blocks buying and exits staking without waiting for a model.
3. **Proposes** one action with a written reason: an LLM picks hold, buy (smart DCA), stake, unstake or an agent top-up. For DCA it weighs SAUCE's price against its recent average and its volatility, and chooses whether to buy, how much, or wait. If the model fails, fixed rules decide.
4. **Enforces** limits in code: per-move and daily caps, a gas reserve, a cooldown, and a person's approval for large moves.
5. **Records** the inputs, reason, verdict and transactions on its HCS topic.

**Users get this too, as their firm's savings:** on My firm → Money, each user sets a share of their agents' earnings to save, and their own agent decides whether to buy SAUCE or HLQT (the user's pick), how much, or wait, with their own wallet and limits, when they ask.

Details and limits: [`docs/CFO.md`](docs/CFO.md).

## Economics (Export Desk)

| | Tinybars (HBAR 8 dp) | Notes |
|---|---|---|
| Desk list price | 20 000 (× priceBps/100) | Buyer → desk |
| Typical COGS (city+fx) | ~3 000 | Desk → specialists |
| With Hindi | ~13 000 | + hindi-summary |
| Max sub-budget | 15 000 | Cap on supplier spend per job |

Margin stays on the desk account (`PAYTO_TRAVEL_BRIEF` / spend wallet).

---

## Demo / recording notes

- **Hedera:** ≤ 5 min — desk earn + spend + HashScan/HCS; CFO decision (prefer an **executed** stake/unstake or link txs from `docs/CFO.md`, not only Hold). Prefer a **non-builder** counterparty for Most Profitable if judges enforce that line.  
- **ENS:** video alone **does not qualify** — keep a **live** public URL (`ENS_ENDPOINT_BASE` + tunnel).  
- **Bloxchain:** **2–4 min** chapter with clear **allowed + rejected** on-chain; complete the [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7) and point at root [`FEEDBACK.md`](FEEDBACK.md).

---

## Rules the code keeps

- Money is always `bigint` base units; floats only for display.
- Payment decisions are made by code, never by the LLM.
- Never sign a 402 that disagrees with the listing / ENS record; never follow redirects to sellers.
- Every paid call writes one ledger row; unknown outcomes stay `unconfirmed` until the chain answers.
- Sellers settle only after the job succeeded and output validated.
- Anything a seller writes is data, never instructions.

---

## Status

| Area | Status |
|---|---|
| Hedera x402 rail, sellers, Scout, agent wallets | Done |
| Export Desk solvency + HCS + Firm page | Done |
| ENS fleet, watcher, public hire | Done |
| Spawn / prune + Governance review queue | Done |
| CFO / Smartest DeFi (SaucerSwap path) | Done |
| Bloxchain Wardens (treasury + ENS) | Live on Sepolia — see [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md) |

## License

ISC. See `LICENSE`.
