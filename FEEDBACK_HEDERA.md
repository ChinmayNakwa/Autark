# Hedera prize coverage + builder feedback

Autark (repo: [ChinmayNakwa/Autark](https://github.com/ChinmayNakwa/Autark)) · demo video ≤ 5 min · Hedera **testnet** via **Blocky402** x402.

This file is (1) our internal qualification checklist for the two Hedera tracks and (2) sponsor feedback on Hedera / Blocky402 / SaucerSwap docs and DX.

---

## 💰 Most Profitable Agent — checklist

| Requirement | Status | Evidence |
|---|---|---|
| Own Hedera account that **earns and spends** | **Met** | Export Desk `0.0.11710368` (`desk.autark.eth` / travel-brief): buyers pay in; desk pays city/FX/Hindi out |
| ≥1 payment **received** for work | **Met** | Desk revenue on `/desk` + HashScan transfers; e.e. buyer → desk tinybar pays |
| ≥1 payment **paid** for own inputs | **Met** | Desk COGS to `fx-rates` / `city-info` / `hindi-summary` (same job) |
| Revenue + cost ledger, txs on HashScan | **Met** | UI `/desk`, `/ledger`, `/flow`; HCS topic [0.0.11732843](https://hashscan.io/testnet/topic/0.0.11732843) |
| Revenue from counterparties **other than the builder** | **Risk** | Qualification text: *payments from your own wallets do not count*. Demo/e2e often uses the team buyer (`0.0.11710366`). The deployed app now lets any signed-in account fund its own agent wallet and hire the desk, so check `/ledger` for a payer other than the team buyer and cite it before judging |
| Users run their own firms | **Met** | Every signed-in user gets an agent Hedera account, listings, daily spending limits and a public profile with a sales record at `/firms/<handle>` (`apps/api/src/firm/`, [`docs/WORKFLOW.md`](docs/WORKFLOW.md)) |
| Public GitHub + README (setup, architecture, economics) | **Met** | README architecture + economics table; `docs/` |
| Demo video ≤ 5 min, earn + spend | **Met** | Combined Autark demo (**3:48**). Earn+spend chapter **0:00–2:13** (see timestamps below) |

### Extra points (Most Profitable)

| Extra | Status |
|---|---|
| Mainnet real revenue | **Not done** (testnet) |
| Earning from other teams’ agents | **Not shown** (same risk as counterparty rule) |
| Ledger on **HCS** | **Met** — topic `0.0.11732843` |
| Discoverable (UCP / directory) | **Partial** — ENS fleet + marketplace registry; not UCP |
| On-chain identity ERC-8004 / HCS-14 | **Met (ERC-8004)** via ENSIP-25 / fleet verification on Hedera registry |

**Idea fit:** subcontracting agent + adaptive solvency (price up / pause / insolvent as runway drops).

---

## 🧠 Smartest DeFi Agent — checklist

| Requirement | Status | Evidence |
|---|---|---|
| AI agent **decides and executes** ≥1 DeFi action on Hedera | **Met on-chain** | CFO `0.0.11710379` (`cfo.autark.eth`): SaucerSwap HBAR→SAUCE swap + xSAUCE stake, circuit-breaker unstake — see [`docs/CFO.md`](docs/CFO.md) HashScan links (e.g. stake `0xba7a1893…`, unstake `0x94d13b91…`) |
| README: setup, architecture, **how it decides** | **Met** | [`docs/CFO.md`](docs/CFO.md) + README treasury row |
| Demo video ≤ 5 min: decision **and action** | **Soft gap** | CFO chapter **2:53–3:25** shows **Decide → Hold** on HCS (correct under break-even). Prefer a short clip/VO that also opens HashScan for an **executed** swap/stake ([decision 5 swap](https://hashscan.io/testnet/transaction/0x713d8759675060ecf9652c4a81e7173f253bbc3e045a78df788b9ca808158abc), [stake](https://hashscan.io/testnet/transaction/0xba7a18933784e900833bd1a8661e7ba15fcd26621977b891dcfb801bb65ee22f)), or re-run Decide with a drill / `CFO_REQUIRE_BREAK_EVEN=0` for camera |

### Extra points (Smartest DeFi)

| Extra | Status |
|---|---|
| Live data (oracles / on-chain) | **Met** — mirror HBAR/USD, SaucerSwap V1/V2, xSAUCE ratio |
| Guardrails / human approval | **Met** — size, liquidity, cooldown, break-even, >2 HBAR needs person |
| Decision audit on **HCS** | **Met** — `CFO_AUDIT_TOPIC` `0.0.11743169` |
| Multiple agents coordinating | **Partial** — CFO reads desk HCS books; tops up agents |
| Smart DCA for users | **Met** — each user's own agent decides whether to buy SAUCE or HLQT, how much, or wait, within code limits and a share of their earnings; a first real buy (4.5 HBAR into 228.66 SAUCE) is on the audit topic as `kind: "user-dca"` (`apps/api/src/dca/`, UI `/firm/money`, [`docs/CFO.md`](docs/CFO.md)) |
| Pays for own data via **x402** | **Met** — buys `defi-pulse` each look |
| ERC-8004 / HCS-14 identity | **Met (ERC-8004)** on fleet / `cfo.autark.eth` |

**Idea fit:** treasury agent with code-enforced guardrails (not “LLM spends freely”).

---

## Honest summary

| Track | Ready to submit? | Watch-outs |
|---|---|---|
| Most Profitable | **Yes**, with counterparty caveat | Prove a **non-builder** payer if judges enforce that line strictly |
| Smartest DeFi | **Yes** on chain + docs | Make sure judges see an **executed** DeFi tx, not only Hold |

Continuity “Built on Hedera” — **out of scope** (not Continuity Track).

---

## Demo video timestamps (Autark combined cut, **3:48**)

File judges watch: `Autark-Demo-3m50.mp4` (same picture as VO-aligned / Neerja mux).

### Most Profitable Agent — **0:00–2:13**

| Time | On screen | Why it counts |
|---|---|---|
| **0:00–0:16** | Landing + “one call, four moves” / Blocky402 | x402 pay-per-call model |
| **0:16–0:30** | HashScan HCS topic `0.0.11732843` | Public revenue / COGS / status books |
| **0:30–0:43** | Export Desk P&L (`desk.autark.eth`) | Firm that earns + spends; margin ~85% |
| **0:43–0:56** | MetaMask → agent Hedera wallet | Real fund into spend account |
| **0:56–1:11** | Marketplace sellers | Discovery before hire |
| **1:11–1:31** | Run task: Request → 402 → Sign → Settle | Live payment **received / paid** on Hedera |
| **1:31–1:47** | Payment receipts + agent log | Per-call economics |
| **1:47–2:00** | Buyer ledger (incl. paid-but-rejected) | Full audit trail |
| **2:00–2:13** | Money-flow diagram | Buyers → desk → specialists |

### Smartest DeFi Agent — **2:53–3:25**

| Time | On screen | Why it counts |
|---|---|---|
| **2:53–3:25** | CFO metrics → Decide now → **Hold** on HCS audit topic | Decision under SaucerSwap / xSAUCE / guardrails; audit on `0.0.11743169`. Soft gap: video shows Hold, not an executed stake/unstake (those txs exist in [`docs/CFO.md`](docs/CFO.md)) |

---

## Builder feedback for Hedera / Blocky402 / SaucerSwap

What we built on Hedera testnet: x402 sellers + Scout (Blocky402 facilitator), Export Desk that earns/spends and publishes books on HCS, ENS-synced fleet status from HCS, and a CFO that buys market data over x402 and moves idle float on SaucerSwap xSAUCE under hard limits.

### What worked well

- **Blocky402 + `@x402/hedera`.** Exact payments with facilitator fee sponsorship matched the “agents pay per call” story; HashScan receipts for settle are easy to show in a demo.
- **HCS as public books.** One ledger topic for the desk (`0.0.11732843`) and a separate CFO audit topic (`0.0.11743169`) made revenue/COGS and treasury decisions independently auditable without a custom explorer.
- **Hedera EVM relay for agent wallets.** Funding a spend wallet from MetaMask was demo-friendly once the EVM alias was funded.
- **SaucerSwap testnet surface.** QuoterV2 + V1 pool as a second price source, plus Mothership xSAUCE, were enough for a real circuit breaker (not a mock venue).

### Where we lost time

1. **MetaMask → Hedera account (EVM alias) funding.** Fee spikes / empty alias caused confusing “insufficient funds” during demos. A short official “fund EVM alias before first WalletConnect tx” checklist next to Blocky402 would help.
2. **Testnet fee vs yield.** ~1.3 HBAR per EVM call vs ~1.7% xSAUCE APY makes honest agents **Hold** forever under a break-even rule. That’s correct economics, but prize videos need an obvious “executed DeFi action.” Docs that say “use a drill / temporarily relax break-even for demos” would align Smartest DeFi judging with testnet reality.
3. **Bonzo Lend testnet.** Simulated deposit `CALLER_NOT_AUTHORIZED` / gateway gaps forced us to mark Bonzo `unsafe` and rely on xSAUCE only. Publishing “which testnet venues accept arbitrary depositors” would save teams days.
4. **Public agent endpoints.** Hedera+ENS hire-by-name demos depend on a stable public URL. We started on ngrok (its agent CLI wants `--url`; older snippets still say other flags) and moved to a hosted API on Render; one canonical public-endpoint recipe in Scaffold HBAR or Blocky402 docs would reduce breakage.

### Small asks

- Example **HCS message schemas** for agent P&L (revenue / cogs / status) as a recommended pattern for Most Profitable.
- Explicit guidance on the **“counterparties other than the builder”** rule for hackathon demos (what counts as an other-team agent vs shared demo wallet).
- Keep Blocky402 testnet facilitator status obvious on the landing page during events.

### Links we used

- Desk HCS: https://hashscan.io/testnet/topic/0.0.11732843  
- CFO audit HCS: https://hashscan.io/testnet/topic/0.0.11743169 (when configured)  
- Blocky402: https://blocky402.com/  
- SaucerSwap docs / test API as wired in `apps/api/src/cfo/saucerswap.ts`
