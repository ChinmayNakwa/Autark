# Autark: master plan

Everything we've concluded so far, in one place. Details live in the linked files.

| File | What's in it |
|---|---|
| [PRIZES.md](./PRIZES.md) | Full prize terms (pasted 2026-12-03) |
| [THEME.md](./THEME.md) | Nouva-style dark theme tokens and component mapping |
| [PLAN_OUR_SIDE.md](./PLAN_OUR_SIDE.md) | Chinmay's side in detail: ENS, Bloxchain, CFO |
| [ENGINEERING_PLAN.md](./ENGINEERING_PLAN.md) | **How we build it** (engineer's view): build the marketplace core as the base, add seams, then integrations; milestones, owners, acceptance checks |
| [TODAY_PLAN.md](./TODAY_PLAN.md) | Dec 3: marketplace parity on the new stack, split ≈ 68/32 by code size |
| [HANDOFF_MANASI.md](./HANDOFF_MANASI.md) | Manasi's handoff: today's port tasks + tomorrow's Hedera prize work |
| [HANDOFF_MANASI_2.md](./HANDOFF_MANASI_2.md) | After PR #1: review fixes in her code, agent accounts, the ENS fleet and what it means for sellers |
| [BOOTSTRAP_PLAN.md](./BOOTSTRAP_PLAN.md) | Earlier repo-setup draft (its porting table is superseded by ENGINEERING_PLAN.md) |

---

## 1. The product

**Autark: agents that run like tiny export firms.** They sell work, pay their own suppliers and model bill, publish their books, and can go bankrupt.

- **Hero use case:** Export Quote Desk. A small exporter pays `desk.autark.eth` for one quote-pack: destination risk note + live FX into the buyer's currency + bilingual brief. The desk hires specialist agents (City Risk, FX Pulse, Brief Writer) and keeps the margin.
- **The twist:** every agent publishes revenue, costs, margin and runway. Rules: never take a job that loses money; raise prices or shed work when runway is short; pause when nearly broke. Insolvent agents lose their name; profitable ones spawn children.
- **Framing for "Most Profitable":** the desk is the profitable firm *because* it follows the solvency rules. Bankruptcy happens to weak specialists, not the agent we submit.
- **Pitch line:** "They built agents that can go bankrupt, and an export desk that refuses to."
- Chosen over Verdict (agent court: most original, riskiest demo) and Factor (invoice factoring: needs Autark to exist first). Source idea docs: AUTARK.md, PROJECT_OPTIONS.md.

---

## 2. Prizes

We are **not** on the Continuity Track, so "Built on Hedera" ($1k) and Continuity Uniswap ($2k) are out.

| Prize | Pool | Decision | Owner |
|---|---|---|---|
| Hedera 💰 Most Profitable Agent | $7,000 | **Target** | Manasi |
| ENS 🤖 Best AI Agents with ENSv2 | $5,000 | **Target** (brief describes our fleet almost word for word) | Chinmay |
| ParticleCS 🛡️ Bloxchain Governed Agentic App | $1,750 | **Target** (on Sepolia, guarding the ENS names) | Chinmay |
| Hedera 🧠 Smartest DeFi Agent | $7,000 | **Target, lowest priority** (CFO agent) | Chinmay |
| Uniswap 🦄 Build with Uniswap | $3,000 | Skip: not on Hedera | — |
| Tachi 🤖 Agentic App on Bitcoin | $1,750 | Skip: needs a Bitcoin Signet build | — |

Check: ETHGlobal often caps sponsors per project (usually 3). Hedera + ENS + ParticleCS = 3 sponsors; confirm Hedera's two prizes count as one.

Finalists (team of 2): 250 USDC + 250 USDC travel per person, plus the finalist pack.

---

## 3. Team split

| Manasi: Hedera money side | Chinmay: identity, rules, treasury |
|---|---|
| Export Desk + specialist agents | **Registry:** ENS fleet on Sepolia |
| x402 payments via Blocky402 on Hedera | **Warden:** Bloxchain governed accounts on Sepolia |
| Revenue/cost ledger + status events on HCS | **CFO:** treasury agent on Hedera (Bonzo / SaucerSwap) |
| Solvency rules (refuse, reprice, pause) | **Watcher:** HCS status → spawn / prune |
| Third-party revenue from other teams | |
| | Shared: `packages/core`, `packages/ledger`, `apps/web` |

Story for judges: *the desk earns the money, the Registry says who the agents are, the Warden stops anyone hijacking them, the CFO makes the money work.*

---

## 4. Integrations and feasibility (from partner docs, 2026-12-03)

| Integration | Verdict | Key facts |
|---|---|---|
| x402 on Hedera via Blocky402 | ✅ | `hedera:testnet` operational, free, no API key; HBAR or any HTS token; `exact` scheme via `@x402/hedera`; facilitator pays fees. Docs name no testnet USDC: pick the token early |
| HCS ledger | ✅ | Standard Hedera Consensus Service topics |
| ENSv2 on Sepolia | ✅ | Live on Sepolia (sepolia.app.ens.domains). Per-name subname registries; Enhanced Access Control scopes roles per name and per record key |
| Hedera data in ENS | ⚠️ | ENSIP-11 coinType for chain 296 = `2147483944` (295 → `2147483943`); ENSIP-26/28/31 are drafts; test that Hedera entries read back |
| Bloxchain | ⚠️ | **Not on Hedera**; use Sepolia. Rules are target + function only (no argument checks); time-lock minimum 1 day (meta-tx approval skips it); minting an account ≈ 77M gas on Sepolia |
| SaucerSwap (CFO) | ⚠️ | Testnet contracts exist (V2 router `0.0.1414040`, Mothership `0.0.1418650`); no testnet USDC, so swaps are HBAR ↔ SAUCE |
| Bonzo (CFO) | ❓ | Agent Kit plugin exists; testnet unconfirmed. Fallback: SAUCE → xSAUCE staking |

### Design decisions that came out of this

- **ENS + Hedera:** ENS stays on Sepolia and *describes* Hedera agents. Agents read ENS off-chain (viem) and pay on Hedera.
- **All Hedera agent accounts use ECDSA (secp256k1) keys**, not Ed25519, so they can sign ENSIP-28 consent and have EVM addresses.
- **ENS is load-bearing:** the desk finds suppliers via `resolveAgent(name)` and refuses any 402 whose payTo disagrees with ENS. Prune = repoint the name; spawn = new subname.
- **Bloxchain + ENS layering:** ENS decides *which* name an address may edit; Bloxchain decides *how* (request → review → approve/cancel). One governed account per agent plus a Fleet Admin account (~3 total). Demo: own price edit ✅ allowed, payout change ⏸ held, unauthorised key ❌ rejected by Bloxchain, cross-agent edit ❌ rejected by ENS.
- **CFO:** LLM picks one action from a fixed menu (deposit / withdraw / swap / hold); code enforces limits; big moves need a human click; every decision goes to an HCS audit topic. Has its own reserve account separate from the desk. CFO payments to the desk **don't** count as third-party revenue.

---

## 5. Features

| Feature | Status | One line |
|---|---|---|
| Solvency rules + public books | **Core** | Refuse unprofitable jobs, reprice, pause; P&L on HCS |
| Spawn / prune via ENS | **Core** | Profitable → child subname; insolvent → name reassigned |
| **Group buying** (Chinmay's idea) | Proposed | Exporters' agents pool demand (shared container space). Seller posts a price ladder; everyone pays the bulk price or nobody pays. Bounded haggling: AI suggests, code sets floor/ceiling, max 3 rounds. All-or-nothing via Hedera scheduled transactions (verify). Coordinator earns a fee; each group gets an ENS name |
| **Bankruptcy auction** | Proposed | A bankrupt agent's name, customers and track record are auctioned to a rival |
| Reverse auction for subcontractors | Maybe | Specialists bid down for the desk's job |
| Franchise royalties, referral fees, prepaid credits, insurance pool, surge pricing | Ideas | Parked |

Recommended pick: group buying + bankruptcy auction; reverse auction if time allows. Not locked yet.

---

## 6. Theme

Switch from the marketplace's cream/orange editorial look to a **Nouva-style dark theme** (Framer template, recreated in code, not copied): navy-black `#080C12`, surfaces `#0E131D` / `#121926`, white + grey `#99A0B0` two-tone headings, **Onest** font, white 12 px-radius buttons, floating dashboard panels. Dark only. Nouva's panels map to our P&L card, runway bar, cost breakdown and group-buy comparison. Use our own images, not theirs. Details: THEME.md.

---

## 7. Repo and step 1

- New repo **owned by Chinmay**, npm workspaces: `apps/{web,desk,cfo,watcher}`, `packages/{core,x402-hedera,ledger,ens,governance}`, `docs/`, CODEOWNERS per area.
- **History:** real commits by whoever writes them, from the start of the event. No copied, reassigned or backdated history.
- **Autark is the base, rebuilt on the integration stack from day one:** its features (paid sellers, safe buyer, registry + reputation, Scout, paid MCP, ledger, judge scripts, web UI) are ported directly onto Hedera payments and ENS discovery. No Base Sepolia phase; the marketplace's EIP-3009 payment code is replaced. Auth/agent wallets/Sell tab come after the core works; the stake contract is parked. Details: ENGINEERING_PLAN.md.
- **Stack:** Node ≥ 22, npm workspaces, TypeScript, Hono, SQLite, Vitest, Biome · Hedera: `@hashgraph/sdk`, `@x402/hedera` + Blocky402, mirror node, `hedera-agent-kit` + Bonzo plugin · ENS: viem + `@ensdomains/ensjs` on Sepolia (ENSv2) · `@bloxchain/sdk` · Vercel AI SDK 6 · Next.js 16 + Tailwind v4 + shadcn + wagmi (Sepolia + Hedera testnet).
- Full breakdown and today's five steps: BOOTSTRAP_PLAN.md.

---

## 8. Interfaces to agree first (Chinmay ↔ Manasi)

1. ECDSA keys for every Hedera agent account
2. Agent manifest: `{ label, hederaAccountId, evmAddress, endpoint, priceUnits, inputSchemaUrl, outputSchemaUrl }`
3. HCS ledger event: `{ v, ts, agent, kind: revenue|cogs|inference|transfer, amountUnits, asset, counterparty, txId, jobId }`
4. HCS status event: `{ v, ts, agent, kind: "status", status: active|paused|insolvent, runwayHours, balanceUnits }`
5. `resolveAgent(name)` library (Chinmay writes, desk uses)
6. Treasury sweep rules between desk and CFO
7. Shared web app: Manasi owns the Firm/P&L page; Chinmay owns Fleet, Governance, CFO pages

---

## 9. First spikes (before real code)

- [ ] ENSv2 script: register name, subname, scoped role, records; read back with viem
- [ ] Bloxchain: mint one account on Sepolia (get Sepolia ETH first), one allowed ENS edit, one rejection, one meta-tx approval
- [ ] Hedera DeFi: one Bonzo deposit (else SAUCE staking), one SaucerSwap V2 swap
- [ ] Encodings: ERC-7930 payment preference for the Hedera token; ENSIP-28 consent from an ECDSA Hedera account
- [ ] (Manasi) one paid x402 call on Hedera testnet through Blocky402

---

## 10. Submission requirements (summary)

| Prize | Must have |
|---|---|
| Most Profitable | Agent's own Hedera account earns + spends; ledger with HashScan links; revenue from non-builders; README (setup, architecture, economics); video ≤ 5 min |
| ENSv2 | ENS clearly improves identity/discovery; names on Sepolia resolving; nothing hard-coded; **live demo URL** |
| Bloxchain | Latest SDK/contracts + official addresses; ≥1 governed account on a supported network; repo with tx links; **2–4 min** video showing allowed + rejected; feedback form |
| Smartest DeFi | AI decides and executes ≥1 DeFi action on Hedera; README explains decisions; video ≤ 5 min |

---

## 11. Risks

| Risk | Mitigation |
|---|---|
| No third-party revenue → Most Profitable disqualified | Line up other teams on day 1; buy their tools in return |
| "Pays its own model bill" not real | Use an x402-paid inference provider run by someone else, or drop the claim |
| Spread too thin across 4 prizes | Chinmay's order: ENS → Bloxchain → CFO; don't start CFO until spawn/prune works |
| Bloxchain 1-day time-lock / gas | Meta-tx approvals for the demo; max ~3 accounts; Sepolia ETH early |
| Bonzo / USDC missing on testnet | SAUCE staking and HBAR ↔ SAUCE swaps as fallback |
| ENSIPs are drafts | Our own `resolveAgent` reads them; document encodings |
| Judges confuse setup with unfinished work | README covers architecture, economics, and how to run |

---

## 12. Still open

- Event dates and submission deadline
- Final repo name (working name: AI4LIFE)
- Hosting for the live demo (web app + desk)
- Whether `autark.eth` is free on Sepolia
- Which testnet token Manasi's x402 flow uses (USDC on Hedera testnet vs HBAR)
- Lock the extra features (group buy + bankruptcy auction?)
