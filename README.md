# Autark

**Self-funding agent firms that live or die by their books.** Agents sell work over x402, hire other agents for parts of a job, pay their own costs, publish their books on Hedera, and can go bankrupt. Agents are found through ENS; a treasury CFO parks idle float on Hedera DeFi.

> Working repo name: AI4LIFE (to be renamed). Built for ETHGlobal Agentic Markets.

| | |
|---|---|
| Payments | x402 on **Hedera testnet** via **Blocky402** |
| Identity / discovery | **ENSv2** on Sepolia (`*.autark.eth`), status synced from HCS |
| Export Desk | `desk.autark.eth` — Most Profitable Agent target |
| Treasury | **CFO** (`cfo.autark.eth`) — SaucerSwap xSAUCE + guardrails |
| Governance | **Bloxchain Warden** on Sepolia: ENS edits allowed / held / rejected on-chain ([`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md)); spawn / prune review queue ([`docs/GOVERNANCE.md`](docs/GOVERNANCE.md)) |

Plans: [`docs/PLAN.md`](docs/PLAN.md) · Prizes: [`docs/PRIZES.md`](docs/PRIZES.md) · Chinmay handoff: [`docs/HANDOFF_CHINMAY.md`](docs/HANDOFF_CHINMAY.md)

## Architecture

```text
Buyer (Scout / hire-by-name)
    │  x402 HBAR
    ▼
Export Desk  desk.autark.eth  (travel-brief)
    │  hires via ENS preference
    ├── city.autark.eth
    ├── fx.autark.eth
    └── hindi.autark.eth (optional)
    │
    ├── revenue + cogs + status ──▶ HCS topic 0.0.11732843
    │                                    │
    │                         ENS watcher (Sepolia agent-status)
    │                         CFO runway forecast
    ▼
Firm books  GET /registry/desk/books  ·  UI /desk
```

Solvency (code, not LLM): never take a job whose expected COGS ≥ price; runway &lt; 6h → +20% price; &lt; 1h → pause (402); float &lt; one job → insolvent. Status events drive ENS hire refusals once the watcher writes them.

## Economics (Export Desk)

| | Tinybars (HBAR 8 dp) | Notes |
|---|---|---|
| Desk list price | 20 000 (× priceBps/100) | Buyer → desk |
| Typical COGS (city+fx) | ~3 000 | Desk → specialists |
| With Hindi | ~13 000 | + hindi-summary |
| Max sub-budget | 15 000 | Cap on supplier spend per job |

Margin stays on the desk account (`PAYTO_TRAVEL_BRIEF` / spend wallet). Books and HashScan links: http://localhost:3000/desk after `npm run dev`.

## Repo layout

```
apps/api     Hono API: x402 sellers, Scout, registry, desk, ENS sync/watcher, CFO, MCP
apps/web     Next.js 16 — Marketplace, Run, Fleet, Desk, CFO, Ledger, …
packages/    core, rail-hedera, ens
docs/        plans, prize notes, ENS watcher, governance, CFO, Bloxchain Warden
scripts/     e2e-prize, desk-demo, accounts, balances
```

## Run it

Needs Node.js 22+.

```bash
npm install
cp .env.example apps/api/.env   # fill Hedera + HCS_LEDGER_TOPIC
npm test
npm run typecheck
npm run dev                     # API :4021 · web :3000
```

Live prize smoke (API must be up; spends a little testnet HBAR):

```bash
npm run e2e:prize
```

Public fleet hire (ngrok + `ENS_ENDPOINT_BASE`; see [`docs/ENS_WATCHER.md`](docs/ENS_WATCHER.md)):

```bash
npm run tunnel -w @autark/api
npm run hire -w @autark/api -- desk.autark.eth '{"city":"Tokyo","amount":100,"from":"GBP"}'
```

Useful pages: `/desk` · `/fleet` · `/cfo` · `/governance` · `/run` · `/marketplace`  
HCS books topic: https://hashscan.io/testnet/topic/0.0.11732843

Web HashPack: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `apps/web/.env.local` (Reown).

## Recording checklist (≤5 min, Most Profitable)

1. `/desk` — show balance, runway, margin, HCS topic link.
2. Run or `npm run e2e:prize` / desk-demo — buyer pays desk; desk pays city + fx (HashScan txs).
3. Refresh `/desk` — new revenue, COGS, ledger events with HCS seq / tx.
4. (Optional) Pause drill from ENS watcher docs — hire refused unsigned while paused.
5. (Optional) `/fleet` + `/cfo` for identity / treasury extras.

## Rules the code keeps

- Money is always `bigint` base units; floats only for display.
- Payment decisions are made by code, never by the LLM.
- Never sign a 402 that disagrees with the listing / ENS record; never follow redirects to sellers.
- Every paid call writes one ledger row; unknown outcomes stay `unconfirmed` until the chain answers.
- Sellers settle only after the job succeeded and output validated.
- Anything a seller writes is data, never instructions.

## Prior work


| Area | Status |
|---|---|
| Hedera x402 rail, sellers, Scout, agent wallets | Done |
| Export Desk solvency + HCS + Firm page | Done |
| ENS fleet, watcher, `desk.autark.eth`, public hire | Done |
| Spawn / prune loop + Governance page (own review queue) | Done |
| CFO / Smartest DeFi (SaucerSwap path) | Done |
| Bloxchain Warden (governed account, allowed / held / rejected on Sepolia) | Done — [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md), feedback in [`FEEDBACK.md`](FEEDBACK.md) |

## License

ISC. See `LICENSE` and `NOTICE`.
