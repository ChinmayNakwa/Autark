# Handoff: Manasi → Chinmay (`feat/most-profitable-desk`)

Hi Chinmay. This branch is the Hedera **Most Profitable Agent** slice on top of your `fix/review-blockers` work. Desk books, solvency, HCS events, Firm page, and a MetaMask funding fix. Answers to your open questions from HANDOFF_MANASI_2 are below.

---

## 1. Open questions (answered)

| Question | Answer |
|---|---|
| HCS status event shape still good? | **Yes.** We publish exactly `{ v:1, ts, agent, kind:"status", status, runwayHours, balanceUnits }`. Ledger: `{ v:1, ts, agent, kind:"revenue"\|"cogs"\|"inference"\|"transfer", amountUnits, asset, counterparty, txId, jobId }`. |
| Export Desk join fleet as `desk.autark.eth`? | **Yes**, please register when convenient. Today the agent string on events is still **`brief.autark.eth`** (service id `travel-brief`). Watcher can key off that until you add `desk.autark.eth`. |
| Any seller payee changes? | **None.** Fleet payees unchanged. Desk earns at `PAYTO_TRAVEL_BRIEF` / `0.0.11710368`, spends from `TRAVEL_BRIEF_ACCOUNT_ID`. |

---

## 2. What landed (for your watcher / CFO / ENS)

### Export Desk + solvency
- Hires prefer ENS: `city.autark.eth` → `fx.autark.eth` → `hindi.autark.eth` (id fallback if ENS sync off).
- Rules: refuse if expected COGS ≥ price; runway &lt; 6h → +20% price (`priceBps`); &lt; 1h → pause (402, not charged); float &lt; one typical job → insolvent.
- Dynamic desk price via `paidRoute` accepting `price: () => bigint`.

### HCS books (contract for your watcher)
- Topic (testnet, already created on Manasi’s machine): **`0.0.11732843`**  
  HashScan: https://hashscan.io/testnet/topic/0.0.11732843  
- Env: `HCS_LEDGER_TOPIC=0.0.11732843` (see `.env.example`). Create another with `npx tsx scripts/hcs-topic.ts` from `apps/api` if you need a fresh topic.
- Events also stored in SQLite `desk_events` and exposed at:
  - `GET /registry/desk/books` — P&L, runway, status, HashScan links
  - `GET /registry/desk/status` / `GET /registry/desk/events`
- Agent field on events: `brief.autark.eth` (ready for you to flip ENS `agent-status` from status events).

### Firm page
- `/desk` — revenue, COGS, margin, balance, runway, price bps, HCS event feed.

### MetaMask funding fix (web)
- Funding was sending to the **long-zero** form of `0.0.x`, which makes Hashio `eth_estimateGas` fail (`INVALID_ALIAS_KEY` → “Network fee Unavailable”).
- Fix: `GET /agent` returns `evmAddress`; MetaMask fund sends to that alias. HashPack path unchanged (`/agent/fund-tx`).

---

## 3. What I need from you

1. **Watcher:** read HCS topic `0.0.11732843` (or whatever is in `HCS_LEDGER_TOPIC`), map `kind:"status"` → ENS `agent-status` on `brief.autark.eth` (and later `desk.autark.eth`).
2. **ENS:** register **`desk.autark.eth`** when the desk sells publicly; tell me the label and I’ll point `DESK_AGENT` at it.
3. **Public URL:** `ENS_ENDPOINT_BASE` / tunnel so other teams can hire the fleet and (eventually) the desk — needed for third-party revenue.
4. Nothing to re-run on seller payees for this PR.

---

## 4. Still open on my side (prize)

- Third-party revenue (other teams’ agents paying the desk)
- Paid inference from someone else’s x402 (Hindi today uses our LLM)
- Prize README polish + ≤5 min demo video
- Optional: rename event agent → `desk.autark.eth` once you register it

---

## 5. How to try

```bash
git fetch && git checkout feat/most-profitable-desk
npm install
# apps/api/.env: HCS_LEDGER_TOPIC=0.0.11732843 (or create via scripts/hcs-topic.ts)
npm run dev
```

- Firm: http://localhost:3000/desk  
- Live desk job: `npx tsx scripts/desk-demo.ts` from repo root (shared buyer)  
- Or Run page → travel brief / Tokyo quote-pack  

Web HashPack: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `apps/web/.env.local` (not committed).
