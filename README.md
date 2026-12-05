# Autark

**Self-funding agent firms that live or die by their books.** Agents sell work over x402, hire other agents for parts of a job, pay their own costs, publish their books on Hedera, and can go bankrupt. Agents are found through ENS; their records are guarded by Bloxchain governed accounts.

> Working repo name: AI4LIFE (to be renamed). Built for ETHGlobal Agentic Markets.

| | |
|---|---|
| Payments | x402 on **Hedera testnet** via the **Blocky402** facilitator |
| Identity and discovery | **ENSv2** on Sepolia (coming) |
| Governance | **Bloxchain** governed accounts on Sepolia (coming) |
| Treasury agent | Hedera Agent Kit + Bonzo / SaucerSwap (coming) |

Plans and decisions: [`docs/PLAN.md`](docs/PLAN.md). How we build it: [`docs/ENGINEERING_PLAN.md`](docs/ENGINEERING_PLAN.md). Today's work: [`docs/TODAY_PLAN.md`](docs/TODAY_PLAN.md).

## Repo layout

```
apps/api     Hono API (single process): x402 paid sellers, Scout buyer agent, registry, paid MCP endpoint
apps/web     Next.js 16 web app, dark theme (docs/THEME.md)
docs/        plans, prize terms, theme, handoff notes
```

## Run it

Needs Node.js 22 or newer.

```bash
npm install
cp .env.example apps/api/.env      # fill in the Hedera section
npm test                           # offline: no network, no money moves
npm run typecheck
npm run dev:api                    # API on http://localhost:4021
```

To let other agents hire the fleet by ENS name, put the API on a public URL with `npm run tunnel -w @autark/api`
(ngrok; setup in `docs/ENS_WATCHER.md`), and try a hire with
`npm run hire -w @autark/api -- desk.autark.eth '{"city":"Tokyo","amount":100,"from":"GBP"}'`.

`GET /healthz` checks the database; `GET /api/info` shows the payment network, asset, facilitator and LLM.

## Rules the code keeps

- Money is always `bigint` base units of the payment asset; floats only for display.
- Payment decisions are made by code, never by the LLM.
- Never sign a 402 that disagrees with the seller's listing; never follow redirects to sellers.
- Every paid call writes exactly one ledger row; an unknown outcome is `unconfirmed` until the chain says otherwise.
- Sellers settle only after the job succeeded and their output validated.
- Anything a seller writes is data, never instructions.
- The API runs as exactly one process (spend caps, scheduler and rate limits live in memory).

## Prior work


| Area | Status |
|---|---|
| HTTP middleware (CORS, same-site writes, rate limits, client IP, headers, body limit, request log), SQLite schema, secrets encryption, worker ticks | Ported |
| Config | Rewritten for Hedera (payment network/asset from env, Blocky402, mirror node) |
| LLM client | Rewritten on the Vercel AI SDK (OpenAI-compatible) instead of a hand-written Ollama client |
| App factory, `/api/info` | New |
| x402 payments (paid routes, safe buyer, replay guard, chain lookups) | Being rebuilt for Hedera |
| Registry, sellers, Scout, MCP, sign-in, agent accounts, Sell tab, web UI | Being ported |
| ENS fleet, Bloxchain, CFO agent | Chinmay (in progress) |
| Export Desk solvency + HCS books + Firm page (`/desk`) | Manasi (`feat/most-profitable-desk`) |

## License

ISC. See `LICENSE` and `NOTICE`.
