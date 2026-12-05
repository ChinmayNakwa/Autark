# Autark: our side of the build

Split of work:
- **Friend:** Hedera money side. Desk + specialist agents, x402 via Blocky402, HCS ledger, solvency rules, third-party revenue. Targets **Hedera Most Profitable Agent**.
- **Us:** identity, rules and treasury. Targets **ENSv2**, **Bloxchain (ParticleCS)** and **Hedera Smartest DeFi Agent**.

See also: [PRIZES.md](./PRIZES.md), [THEME.md](./THEME.md), [AUTARK.md](../../Downloads/AUTARK.md) (idea doc).

---

## 1. What we build

Three pieces. Build in this order: each later piece leans on the earlier one, and the prize value per hour drops down the list.

| # | Piece | Chain | Prize | One line |
|---|---|---|---|---|
| 1 | **Registry**: ENS fleet | Ethereum Sepolia | ENSv2 ($5k) | Every agent is a subname. Agents find, check and pay each other by reading ENS. Weak agents get pruned, strong ones spawn children. |
| 2 | **Warden**: governed account | Ethereum Sepolia | Bloxchain ($1.75k) | Bloxchain accounts (one per agent + a fleet admin) hold the ENS roles. Routine record edits go through, sensitive ones wait for review, attacks are rejected on-chain. |
| 3 | **CFO**: treasury agent | Hedera testnet | Smartest DeFi ($7k) | Manages the desk's money: lends spare cash on Bonzo, pulls it back when runway drops, swaps to HBAR for fees on SaucerSwap. |

Story for judges: *the desk earns the money (friend), the Registry tells the world who the agents are, the Warden stops anyone hijacking them, and the CFO makes the money work.*

---

## 2. Piece 1: Registry (ENS fleet)

### Names

```
autark.eth                      (or an event-friendly Sepolia name if taken)
├── desk.autark.eth             Export Desk (prime)
├── fx.autark.eth               FX Pulse
├── risk.autark.eth             City Risk
├── brief.autark.eth            Brief Writer
├── cfo.autark.eth              CFO agent
└── desk-2.autark.eth           spawned child (created live in the demo)
```

### Records per agent

| Record | Standard | Value |
|---|---|---|
| `agent-context` | ENSIP-26 | Short Markdown/JSON: what it sells, price, input/output schema link, Hedera account ID (`0.0.x`) |
| `agent-endpoint[web]`, `[mcp]` | ENSIP-26 | x402 HTTP endpoint; MCP endpoint if the desk exposes one |
| Address for Hedera testnet | ENSIP-11 | EVM address under coinType `0x80000000 \| 296` = `2147483944` (mainnet 295 → `2147483943`) |
| `payment-preference` | ENSIP-31 (draft) | ERC-7930 entry: USDC on Hedera (token's EVM address + chain 296) |
| `accounts[296]` + consent proof | ENSIP-28 (draft) | The agent's Hedera account(s), each with an EIP-712 consent signature |
| `agent-registration` | ENSIP-25 | Link to the agent's ERC-8004 / HCS-14 registry entry (stretch; shared with friend's Hedera extra point) |
| Status text (custom) | none | `active` / `paused` / `insolvent` / `replaced-by:<name>` |

### What makes it non-cosmetic (the qualification test)

- **The desk finds its suppliers through ENS, not a database.** Shared library `resolveAgent(name)` returns endpoint, price, payTo, schema. The friend's desk calls it before every hire.
- **The desk checks the 402 against ENS.** If the seller's 402 names a different payTo than its ENS record, the desk refuses (the marketplace's payTo-swap check, with ENS as the source of truth).
- **Prune = repoint.** When an agent goes insolvent, its name is marked and reassigned to a replacement. The desk's next hire follows the name automatically, with no code change.
- **Spawn = new subname with records**, created when the desk is profitable.
- Nothing hard-coded: the demo UI reads everything live from Sepolia.

### Spawn / prune loop

```
Friend's agents post to HCS ──▶ our watcher reads the status events
   insolvent for a full epoch ──▶ Warden: propose "reassign risk.autark.eth" (held for review) ──▶ approve ──▶ records point to risk-v2
   profitable for N jobs      ──▶ Warden: propose "create desk-2.autark.eth" (held for review) ──▶ approve ──▶ child goes live
```

---

## 3. Piece 2: Warden (Bloxchain governed account)

Bloxchain is **not** on Hedera (official networks: Sepolia, Base Sepolia, OP/Arb Sepolia, Arc, Robinhood testnets + mainnets). It lives on **Ethereum Sepolia**, next to ENS, and guards the names.

### What the docs told us (2026-12-03) and how it shapes the design

- Bloxchain rules are **target contract + function selector** only. No rules on arguments, so it can't tell "edit my name" from "edit someone else's name".
- **ENSv2 Enhanced Access Control** *does* scope permissions per name and per record key (e.g. a role on one name's `url` text only).
- So the two layer cleanly: **ENS decides *which* name/record an address may touch; Bloxchain decides *how* a change happens** (who may request, who approves, time-lock).

### Design: one governed account per agent ("coordinated Account fleet", a Bloxchain-suggested direction)

```
Fleet Admin account (Bloxchain)  ── holds the parent name's registry roles (spawn / prune)
Agent accounts (Bloxchain), one per demo agent ── each holds ENS roles on ITS OWN subname only
```

| Action | Enforced by | Outcome | Demo role |
|---|---|---|---|
| Agent's account updates its own price / endpoint text | Bloxchain role has `setText` selector; ENS role on own name | ✅ Goes through | Allowed |
| Change an agent's payout address (`setAddr`) | Bloxchain: request → on hold → approver key approves | ⏸ Review-before-settle | Held |
| Prune / reassign a subname, spawn a child | Fleet Admin account, request → approve | ⏸ Review-before-settle | Held |
| A key without the role tries any call, or a non-whitelisted target | Bloxchain reverts (`NoPermission` / not whitelisted) | ❌ Rejected on-chain by Bloxchain | Rejected |
| Agent account tries to edit **another** agent's record | ENS EAC reverts (no role on that name) | ❌ Rejected on-chain by ENS | Bonus for the ENS track |
| Pending payTo change looks wrong | Approver cancels | Ends `CANCELLED` on-chain | Rejected (alternative) |

Roles per account: owner (human), agent key (request only), approver key (approve/cancel), watcher bot (request prune/spawn only).

### Gotchas from the docs

- **Time-lock minimum is 1 day** on the direct request/approve path (range 1–90 days). Approving earlier reverts. For a live demo either: file the request ≥ 1 day before recording, or use the **meta-transaction approval path**, which settles on the approver's signature without the delay.
- **Minting an account is very gas-heavy on Sepolia** (~77M gas observed, 100M gas limit; must be a direct EOA call to BasicFactory). Keep it to ~3 accounts (Fleet Admin + 2 demo agents) and collect Sepolia ETH early.
- BasicAccount/BasicFactory are outside the Nethermind audit; platform is beta. Fine for testnet.
- Meta approvals use plain `ecrecover`: approver keys must be EOAs.
- Unverified: that an ENSv2 registry/resolver accepts a contract account (our Bloxchain account) as a role holder. EAC grants to addresses, so it should; spike 2 confirms.

---

## 4. Piece 3: CFO (Hedera treasury agent)

### What it decides

| Situation | Action | Venue |
|---|---|---|
| Liquid cash > runway target + surplus threshold | Deposit the surplus | Bonzo (lending) |
| Runway below target | Withdraw back to the desk | Bonzo |
| HBAR below fee buffer | Swap a little USDC → HBAR | SaucerSwap |
| Otherwise | Hold (and say why) | none |

**Venue status on Hedera testnet (from docs, 2026-12-03):**
- SaucerSwap testnet contracts exist: V1 router `0.0.19264`, V2 SwapRouter `0.0.1414040`, V2 QuoterV2 `0.0.1390002`, WHBAR `0.0.15058`, SAUCE `0.0.1183558`, xSAUCE `0.0.1418651`, Mothership (SAUCE→xSAUCE staking) `0.0.1418650`. **No testnet USDC listed**, so pool liquidity for USDC pairs is unknown.
- Bonzo: a Hedera Agent Kit plugin exists (deposit / withdraw / borrow / repay); testnet support **not confirmed** (npm page unreadable, only third-party testnet examples).
- **Fallback if Bonzo testnet fails:** "park surplus" = stake SAUCE → xSAUCE via SaucerSwap's Mothership (a real yield deposit on testnet), and swaps go HBAR ↔ SAUCE on V2.

Inputs: the desk's revenue/cost ledger from the friend's HCS topic (burn rate, runway), Bonzo supply rate, SaucerSwap price, and a market data feed bought via x402 (extra point: "pays for its own data").

### How it decides (smart, but safe)

1. LLM reads the inputs and picks **one action from the fixed menu** with a written reason.
2. Code checks the guardrails: max amount per action, keep ≥ N hours of runway liquid, slippage cap, cooldown between moves.
3. Moves above a size limit wait for a **human approve button** in the UI.
4. Every decision (inputs, choice, reason, result, tx ID) is posted to **our own HCS audit topic**.

That hits most Smartest DeFi extra points: live data, guardrails + human approval, HCS audit trail, multiple agents (CFO + desk), x402 data.

### Money boundary with the friend's side

- The desk keeps its operating account. The CFO has its **own reserve account**.
- Desk sweeps surplus → CFO reserve; CFO tops the desk back up when runway is low. Plain HTS transfers, visible on HashScan.
- Payments from the CFO to the friend's agents come from **our own team**, so they **don't count** as third-party revenue for Most Profitable.

---

## 5. Interfaces to agree with the friend (do this first)

| # | Interface | Owner | Draft |
|---|---|---|---|
| 1 | **Agent account keys** | Friend | All Hedera agent accounts use **ECDSA (secp256k1)** keys, not Ed25519. Needed for ENSIP-28 consent signatures and EVM addresses. |
| 2 | **Agent manifest** | Both | `{ label, hederaAccountId, evmAddress, endpoint, priceUnits, inputSchemaUrl, outputSchemaUrl }` per agent. She fills values, we publish them to ENS. |
| 3 | **Ledger event on HCS** | Friend writes, CFO reads | `{ v:1, ts, agent, kind: "revenue"\|"cogs"\|"inference"\|"transfer", amountUnits, asset, counterparty, txId, jobId }` |
| 4 | **Status event on HCS** | Friend writes, watcher reads | `{ v:1, ts, agent, kind:"status", status:"active"\|"paused"\|"insolvent", runwayHours, balanceUnits }` |
| 5 | **`resolveAgent(name)` library** | We write, desk uses | Returns endpoint, price, payTo, schema, status from ENS. Desk refuses any 402 that disagrees. |
| 6 | **Treasury sweep rules** | Both | Who triggers a sweep, minimum the desk keeps, who holds which key. |
| 7 | **Shared UI** | Both | One Next.js app in the Nouva theme. Friend: Firm/P&L page. Us: Fleet, Governance, CFO pages. |

---

## 6. Build phases

### Phase 0: spikes (first day, before any real code)

Each spike answers yes/no. If one fails, adjust the plan before building.

- [ ] **ENSv2 on Sepolia** (confirmed deployed: ENS App https://sepolia.app.ens.domains, addresses on https://docs.ens.domains/learn/deployments). From a script: register a name, attach a subname registry, create a subname, grant a role scoped to one name / one text key, set records. Confirm viem `getEnsText` resolves it through the Sepolia Universal Resolver.
- [ ] **Bloxchain:** get Sepolia ETH first (minting ~77M gas). Mint one BasicAccount, whitelist the ENS resolver's `setText` selector, give it an ENS role on one subname, push one allowed edit, get one `NoPermission` revert, and one request approved via the meta-transaction path (no 1-day wait).
- [ ] **Hedera DeFi on testnet:** Bonzo deposit/withdraw via Agent Kit plugin; one swap on SaucerSwap V2 (`0.0.1414040`). If Bonzo fails, try SAUCE → xSAUCE staking via Mothership (`0.0.1418650`). Find out which testnet USDC the friend's x402 flow uses and whether any pool trades it.
- [ ] **Encodings:** produce a valid ERC-7930 entry for USDC on Hedera testnet and an ENSIP-28 consent signed by an ECDSA Hedera account. Confirm a resolver/viem reads them back.

### Phase 1: Registry
- [ ] Script: register names + subnames, write all records from the agent manifest
- [ ] `resolveAgent(name)` library + tests; hand it to the friend
- [ ] ENSIP-28 consent proofs for each agent account
- *Check:* desk hires `fx.autark.eth` by name, and changing the record changes who gets hired.

### Phase 2: Warden
- [ ] Governed account owns `autark.eth`; roles and rules per §3
- [ ] Allowed (price update), held (payTo change → approve), rejected (cross-agent edit) all work on-chain
- *Check:* three Sepolia tx links, one per outcome.

### Phase 3: Spawn / prune loop
- [ ] Watcher reads friend's HCS status events
- [ ] Insolvent → reassign proposal via Warden → approve → name repointed
- [ ] Profitable → spawn proposal → approve → child live with records
- *Check:* force an agent insolvent in the demo; the desk's next hire goes to the replacement.

### Phase 4: CFO
- [ ] Read ledger from HCS, compute runway
- [ ] Decision loop + guardrails + approval queue
- [ ] Bonzo deposit/withdraw, SaucerSwap swap
- [ ] HCS audit topic
- *Check:* one deposit, one withdrawal triggered by low runway, one rejected-by-guardrail decision, all on HashScan.

### Phase 5: UI, demo, submission
- [ ] **Fleet page:** live ENS tree, each agent's records + status, spawn/prune history
- [ ] **Governance page:** pending reviews with approve/cancel, allowed vs rejected log with Etherscan links
- [ ] **CFO page:** runway, positions, decision feed with reasons and HashScan links
- [ ] Live demo URL deployed (ENS requires it)
- [ ] README sections, feedback form, videos (see §8)

---

## 7. Demo beats (our part, ~2 min inside the team's video)

1. Fleet page: `desk.autark.eth` resolves live; show its records.
2. Desk hires `risk.autark.eth` → we edit risk's price through the Warden (allowed) → next hire uses the new price.
3. A rogue key tries to change `fx.autark.eth`'s payout address → **rejected on-chain**.
4. `risk` goes insolvent → prune proposal → approve → name points to `risk-v2` → desk's next hire goes there.
5. Desk is profitable → spawn `desk-2.autark.eth` (approved).
6. CFO: surplus → Bonzo deposit; runway dips → withdraw; a too-large move is blocked by guardrails. Decision trail on HCS.

---

## 8. Prize checklists (our three)

**ENSv2**
- [ ] ENS clearly improves identity/discoverability (desk resolves suppliers by name)
- [ ] Names registered on Sepolia and resolving (Mainnet bonus: stretch)
- [ ] No hard-coded values in the demo
- [ ] **Working live demo URL** (video alone fails)

**Bloxchain**
- [ ] Latest public `@bloxchain/contracts` + `@bloxchain/sdk`, official addresses
- [ ] Deployed on a supported network (Sepolia) with ≥1 governed Account
- [ ] Repo with setup, architecture, explorer/tx links
- [ ] **2–4 min** video showing an allowed and a rejected action on-chain
- [ ] Bloxchain Builder Feedback Form filled, noted in the write-up

**Smartest DeFi**
- [ ] AI agent decides on and executes ≥1 DeFi action on Hedera testnet
- [ ] README covers setup, architecture and how the agent decides
- [ ] ≤ 5 min video showing a decision and the action

Separate video cuts per prize are probably needed (Bloxchain's 2–4 min limit vs others' ≤ 5 min).

---

## 9. Risks

| Risk | Mitigation |
|---|---|
| ENSv2 not usable on Sepolia the way the brief implies | Spike first; fall back to current ENS contracts on Sepolia and say so in the README |
| Bloxchain can't scope rules per name (confirmed: selector-level only) | One account per agent + ENS EAC per-name roles (§3) |
| Bloxchain 1-day minimum time-lock | Meta-transaction approval for the live demo, or file requests a day before recording |
| Bloxchain account minting costs ~77M gas on Sepolia | Max ~3 accounts; collect Sepolia ETH on day 1 |
| No USDC on SaucerSwap testnet | CFO swaps HBAR ↔ SAUCE; USDC only moves between our accounts |
| Bonzo / SaucerSwap testnet missing liquidity or broken | Spike first; if only one works, CFO uses that one; worst case a simple deposit-only strategy |
| ENSIP-26/28/31 are drafts; tools may not read Hedera entries | Our own `resolveAgent` reads them; document the exact encoding |
| ETHGlobal sponsor cap (often 3 per project) | Hedera + ENS + ParticleCS = 3 sponsors; confirm Hedera's two prizes count as one sponsor |
| Spreading too thin across three prizes | Strict order: Registry → Warden → CFO. Don't start CFO until the Phase 3 check passes |

## 10. Still unknown

- Event dates and submission deadline
- Whether `autark.eth` is free on Sepolia
- Repo layout with the friend (one monorepo vs two repos sharing the `resolveAgent` package)
