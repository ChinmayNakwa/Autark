# Handoff: Manasi → Chinmay

Desk / Most Profitable work is on `main`. This note tracks what Manasi shipped, what you finished after that, and what is still open.

---

## 1. Open questions (answered)

| Question | Answer |
|---|---|
| HCS status event shape still good? | **Yes.** `{ v:1, ts, agent, kind:"status", status, runwayHours, balanceUnits }`. Ledger: `{ v:1, ts, agent, kind:"revenue"\|"cogs"\|"inference"\|"transfer", amountUnits, asset, counterparty, txId, jobId }`. |
| Export Desk join fleet as `desk.autark.eth`? | **Yes — done.** `DESK_AGENT` is `desk.autark.eth`; `brief.autark.eth` has `replaced-by:desk.autark.eth`. |
| Any seller payee changes? | **None.** |

---

## 2. What Manasi landed (desk)

- ENS-preferred hire: `city` / `fx` / `hindi.autark.eth`
- Solvency: refuse / +20% price / pause / insolvent + HCS status
- HCS topic **`0.0.11732843`** — https://hashscan.io/testnet/topic/0.0.11732843
- Firm API `/registry/desk/*` + UI `/desk`
- MetaMask fund → agent EVM alias (not long-zero)
- Prize smoke: `npm run e2e:prize` (from repo root; API must be up)

---

## 3. What’s left for you (Chinmay)

### A. Desk discovery / third-party hire — DONE

- [x] HCS → ENS status watcher (`docs/ENS_WATCHER.md`)
- [x] `desk.autark.eth` registered; desk events use that name
- [x] Public URL path: `npm run tunnel`, `hire-by-name`, endpoint sync
- [ ] Keep tunnel/`ENS_ENDPOINT_BASE` live for demos when others hire the fleet

### B. ENSv2 prize

- [ ] Live demo URL for the ENS submission (video alone fails)
- [x] Fleet page + watcher UI section
- [ ] Full spawn/prune product loop (insolvent → reassign → hire replacement) if still thin beyond status flips

### C. Bloxchain / ParticleCS — NOT STARTED

See [`docs/BLOXCHAIN.md`](./BLOXCHAIN.md).

- [ ] `@bloxchain/sdk` + official addresses; ≥1 governed Account on Sepolia
- [ ] Allow / hold / reject demo txs + 2–4 min video
- [ ] Root `FEEDBACK.md` + Builder Feedback Form

### D. Smartest DeFi / CFO — DONE (code)

- [x] CFO reads HCS books, runway, SaucerSwap path, guardrails, `/cfo`, drills (`docs/CFO.md`)
- [ ] ≤5 min CFO video for that prize submission

### E. Shared submission glue

- [ ] Governance UI only needed once Bloxchain exists
- [ ] Coordinate videos with Manasi (Most Profitable ≤5 min; Bloxchain 2–4; ENS live URL)

---

## 4. Still open on Manasi’s side

- [x] Prize README polish (`README.md`)
- [x] `e2e:prize` live path
- [ ] ≤5 min Most Profitable demo video (recording checklist in README)
- [ ] Real third-party teams paying the desk (prove with `hire-by-name` while tunnel is up; lining up humans is manual)
- Paid third-party inference: **not claimed** (Hindi uses our LLM)

---

## 5. How to try

```bash
git checkout main && git pull
npm install
npm run dev
npm run e2e:prize
```

- Firm: http://localhost:3000/desk  
- Fleet / CFO: `/fleet` · `/cfo`  
- HashPack: `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `apps/web/.env.local`
