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

## 3. What’s left for you (Chinmay)

Suggested order from PLAN_OUR_SIDE: **ENS watcher → Bloxchain → spawn/prune → CFO → demos**.

### A. Blocks Manasi’s third-party revenue / desk discovery

1. **Watcher:** read HCS topic `0.0.11732843` (or whatever is in `HCS_LEDGER_TOPIC`), map `kind:"status"` → ENS `agent-status` on `brief.autark.eth` (and later `desk.autark.eth`). Paused/insolvent names must be refused before signing (already wired in `ensRefusal` / SafePayer once status flips).
2. **ENS:** register **`desk.autark.eth`** when the desk sells publicly; tell Manasi the label so `DESK_AGENT` / event `agent` can point at it.
3. **Public URL:** set `ENS_ENDPOINT_BASE` (tunnel or deploy) and re-run `ens:register` so fleet endpoint records are not `http://localhost:4021`. Other teams cannot hire the fleet/desk by name until this is public.
4. Seller payees: **no re-run needed** for this desk work (none changed).

### B. ENSv2 prize (your side)

5. Live demo URL (ENS requires a working demo, not video alone).
6. Fleet page polish if anything is still localhost-only in the recorded demo.
7. Spawn/prune loop: insolvent → reassign proposal → approve → name repointed; profitable → spawn child with records (PLAN_OUR_SIDE § Phase 3). Depends on watcher reading Manasi’s HCS status events.

### C. Bloxchain / ParticleCS ($1,750) — Warden

8. Latest `@bloxchain/contracts` + `@bloxchain/sdk`, official deployment addresses.
9. ≥1 governed Account on Sepolia (plan: Fleet Admin + per-agent accounts; mint gas is high — keep to ~3).
10. Demo on-chain: **allowed** (e.g. own `setText` price/endpoint), **held** (e.g. payout `setAddr` → review → meta-tx approve), **rejected** (no role / wrong target).
11. Repo notes + explorer/tx links; **2–4 min** video of allow + reject; root **`FEEDBACK.md`** + [Bloxchain Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7).

### D. Smartest DeFi / CFO (Hedera)

12. CFO reads desk ledger from HCS; compute runway.
13. Decision loop + guardrails + human approval for large moves.
14. Bonzo deposit/withdraw and/or SaucerSwap; HCS audit topic for decisions.
15. CFO page (runway, positions, decision feed + HashScan).
16. ≤5 min video: one decision + one on-chain action (+ one blocked by guardrail if you can).

### E. Shared submission glue

17. Governance UI: pending reviews approve/cancel; allowed vs rejected log with Etherscan links.
18. Coordinate video cuts with Manasi (Hedera Most Profitable ≤5 min; Bloxchain 2–4 min; ENS live URL).

---

## 4. Still open on Manasi’s side (prize)

- Third-party revenue (other teams’ agents paying the desk) — needs your public ENS endpoints (§3.A)
- Paid inference from someone else’s x402 (Hindi today uses our LLM)
- Prize README polish + ≤5 min demo video (earn + spend + `/desk` / HCS)
- Optional: rename event agent → `desk.autark.eth` once you register it

---

## 5. How to try

```bash
git checkout main && git pull   # desk work is merged
npm install
# apps/api/.env: HCS_LEDGER_TOPIC=0.0.11732843 (or create via scripts/hcs-topic.ts)
npm run dev
```

- Firm: http://localhost:3000/desk  
- Live desk job: `npx tsx scripts/desk-demo.ts` from repo root (shared buyer)  
- Or Run page → travel brief / Tokyo quote-pack  

Web HashPack: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `apps/web/.env.local` (not committed).
