# ETHGlobal Agentic Markets: prizes

Reference copy of the prize page (https://ethglobal.com/events/agenticmarkets/prizes), pasted on 2026-12-03. Check the live page before submitting: sponsors can change terms.

## Overview

| Sponsor | Prize | Pool | Split |
|---|---|---|---|
| Hedera | 💰 Most Profitable Agent | $7,000 | $4,000 / $2,000 / $1,000 |
| Hedera | 🧠 Smartest DeFi Agent | $7,000 | $4,000 / $2,000 / $1,000 |
| Hedera | ♻️ Built on Hedera (Continuity Track only) | $1,000 | Split evenly between qualifying projects |
| ENS | 🤖 Best Integration of AI Agents with ENSv2 | $5,000 | $2,000 / $1,500 / $1,000 / $500 |
| Uniswap Foundation | 🦄 Build with Uniswap | $3,000 | $1,500 / $1,000 / $500 |
| Uniswap Foundation | 🦄 Build with Uniswap (Continuity Track only) | $2,000 | $1,000 / $1,000 |
| Tachi | 🤖 Best Agentic App on Bitcoin with Tachi | $1,750 | $1,000 / $500 / $250 |
| ParticleCS | 🛡️ Best Governed Agentic App with Bloxchain Protocol | $1,750 | $1,000 / $500 / $250 |

Sponsor totals: Hedera $15,000 · Uniswap $5,000 · ENS $5,000 · Tachi $1,750 · ParticleCS $1,750.

---

## Finalist prizes (ETHGlobal)

Per person, by team size, if the project is selected as a finalist:

| Team size | Prize / person | Travel / person |
|---|---|---|
| Solo | 250 USDC | None |
| 2 people | 250 USDC | 250 USDC |
| 3–5 people | 1,000 USDC | 500 USDC |

Travel reimbursement is for one in-person ETHGlobal hackathon within 365 days.

Finalist pack (every finalist): $828 off ETHGlobal Plus (Stripe checkout), finalist hoodie, $10,000 AWS credits (claim via eg.to/how-to-aws with the coupon OrgID).

---

## Hedera ($15,000)

EVM chain; Solidity or SDKs (JS, Java, Python, Rust, Go, Swift). Hashgraph consensus, ~3 s finality, USD-priced fees.

### 💰 Most Profitable Agent: $7,000 (1st $4,000 · 2nd $2,000 · 3rd $1,000)

Build an agent on Hedera that pays its own way: earns from real counterparties, pays for its own inference, data and compute, and keeps running without being topped up. **The agent with the healthiest books wins.**

Ideas given:
- **Service agent:** sells inference, research or data behind x402; pays its own model costs from earnings.
- **Subcontracting agent:** takes a job, hires other agents for parts, keeps the margin.
- **Market agent:** makes markets in HTS tokens, funds itself from the spread.
- **Adaptive agent:** raises prices, cuts spending or shuts down gracefully as its balance changes.

Qualification:
- [ ] Agent has its own Hedera account that both earns and spends
- [ ] Receives at least one payment for work done
- [ ] Pays for at least one of its own inputs
- [ ] Revenue and cost ledger covering the demo period, transactions viewable on HashScan
- [ ] Revenue from counterparties other than the builder (**payments from your own wallets do not count**)
- [ ] Public GitHub repo; README covers setup, architecture and economic model
- [ ] Demo video ≤ 5 min showing the agent earning and spending

Extra points:
- Running on mainnet with real revenue, however small
- Earning from other teams' agents during the hackathon
- Revenue and cost ledger published on HCS
- Discoverable by other agents through UCP or a directory
- On-chain agent identity using ERC-8004 or HCS-14

Resources: [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) · [Hedera Skills](https://github.com/hedera-dev/hedera-skills) · [Hedera Agent Kit](https://github.com/hashgraph/hedera-agent-kit-js) · [Blocky402 facilitator](https://blocky402.com/) · [Docs](https://docs.hedera.com/) · [Discord](https://hedera.com/discord)

### 🧠 Smartest DeFi Agent: $7,000 (1st $4,000 · 2nd $2,000 · 3rd $1,000)

An AI agent that makes its own DeFi decisions on Hedera. Judged on **how smart and useful** it is, not how much it earns.

Ideas given: news trader on a prediction market; liquidation guardian; smart DCA sized by price/volatility; order manager for SaucerSwap limit orders; treasury agent proposing multisig moves.

Qualification:
- [ ] AI agent decides on and executes at least one DeFi action on Hedera testnet or mainnet (trade, order, deposit, repayment, vote)
- [ ] Public GitHub repo; README covers setup, architecture and how the agent decides
- [ ] Demo video ≤ 5 min showing a decision and the action

Extra points: reacts to live data (oracle prices, news, on-chain events); guardrails (spending limits, human approval for large moves); decision audit trail on HCS; multiple agents coordinating or competing; **pays for its own data via x402**; on-chain identity via ERC-8004 or HCS-14.

Resources: [Scaffold HBAR](https://docs.hedera.com/solutions/tools/scaffold-hbar) · [Docs](https://docs.hedera.com/) · [Discord](https://hedera.com/discord)

### ♻️ Built on Hedera: $1,000 (Continuity Track only, split evenly)

For a project already built on Hedera (earlier hackathon or existing), moved forward substantially.

Qualification:
- [ ] Project existed before, on Hedera
- [ ] Substantive new work during the event (new features, new Hedera services, or significant architecture change); polish and bug fixes don't qualify
- [ ] Public repo; README separates what existed before from what is new (commit history or diff ideally)
- [ ] Demo video ≤ 5 min focused on the new work

Extra points: real users/traction/deployment beyond the demo; newly integrated Hedera services; post-hackathon roadmap.

Resources: [Code snippets](https://github.com/hedera-dev/hedera-code-snippets) · [Code repo](https://docs.hedera.com/solutions/tools/code-repo) · [Developer tooling](https://hedera.com/developer-tooling/) · [Start building](https://hedera.com/start-building/)

---

## ENS ($5,000)

### 🤖 Best Integration of AI Agents with ENSv2: $5,000 (1st $2,000 · 2nd $1,500 · 3rd $1,000 · 4th $500)

A functional project where ENSv2 gives agents a name others can **find, verify and pay**. Directions named in the brief:
- Manage the agent fleet as a **subtree** of your namespace: spawn new agents under it, or an **evolutionary loop** that prunes weak agents and regrows the fleet
- **Enhanced Access Control:** delegate rights to edit specific records to an agent, or let agents share them
- Publish what an agent does and how to reach it over **MCP or A2A**
- Link the name to its entry in an **on-chain agent registry**
- List the **accounts it operates**, each with signed consent
- Declare which **assets and chains** it prefers to be paid in

Qualification:
- [ ] ENS clearly improves the agents' identity or discoverability (not a cosmetic add-on)
- [ ] Agent names registered on **Sepolia or Mainnet** and resolving (bonus for Mainnet)
- [ ] Functional demo, no hard-coded values
- [ ] Link to a **working live demo** (a video alone doesn't qualify)

Resources:
- [ENSIP-25: AI Agent Registry ENS Name Verification](https://docs.ens.domains/ensip/25)
- [ENSIP-26: Agent Text Records](https://docs.ens.domains/ensip/26)
- [ENSIP-28: ENS Name Owned Accounts](https://docs.ens.domains/ensip/28)
- [ENSIP-31: Payment Preferences](https://docs.ens.domains/ensip/31)
- [ENSv2 docs](https://docs.ens.domains/ensv2/overview) · [Agent-native CLI](https://github.com/ensdomains/ens-cli) · [Building with AI](https://docs.ens.domains/building-with-ai/)

---

## Uniswap Foundation ($5,000)

### 🦄 Build with Uniswap: $3,000 (1st $1,500 · 2nd $1,000 · 3rd $500)
### 🦄 Build with Uniswap, Continuity Track: $2,000 (1st $1,000 · 2nd $1,000)

Build on or integrate any part of the Uniswap stack: Uniswap API, AMM v2/v3/v4, CCA, other Uniswap protocols, new v4 hooks, extensions or improvements to official Uniswap repos, or ecosystem tooling.

Qualification (both):
- [ ] Public open-source GitHub repo
- [ ] `FEEDBACK.md` in the repo
- [ ] Uniswap Developer Feedback Form submitted (https://developers.uniswap.org/hackathon-feedback) with the link to `FEEDBACK.md`
- [ ] README points to the relevant contracts and lines of code so the integration can be verified

Submissions without these are reviewed and audited before winners are finalised.

---

## Tachi ($1,750)

Agentic execution layer for Bitcoin: smart contracts on native self-custodial BTC (TAURUS vaults, SatVM for EVM execution, HATs and RIPs verification primitives). Remix IDE, EVM SDK and MCP server available.

### 🤖 Best Agentic App on Bitcoin with Tachi: $1,750 (1st $1,000 · 2nd $500 · 3rd $250)

EVM apps on Bitcoin where AI agents discover services, transact and act with verifiable safeguards.

Qualification:
- [ ] Deploy a smart contract using Tachi on **Bitcoin Signet**
- [ ] Demonstrate a working end-to-end flow

Inspirations:
- **A2A payments (x402 on Tachi):** agent pays another agent/API for market data, risk analysis, execution advice. E.g. requests a BTC risk signal, gets 402, pays with a test ERC-20, receives the response. Stretch: spending limits, payment receipts, usage-based billing.
- **Discover & hire agents (ERC-8004):** register two agents, discover one by capability, invoke it, record feedback. Stretch: ERC-8183-inspired test-token escrow with a designated evaluator.
- **Guarded agentic DeFi:** agent proposes/executes a DeFi action; a Tachi contract rejects actions outside the user's spending limit or permitted targets. Show both an allowed and a rejected action. Stretch: verifiable evidence for model outputs (zkML optional).

Resources: [Docs](https://docs.tachibtc.com/evm) · [Telegram](https://t.me/+hyoDQk1mUxxjMTgy) · [Remix on Tachi](https://remix.tachibtc.com/) · [MCP](https://mcp-signet.tachibtc.com/) · [Signet faucet](https://faucet.tachibtc.com/signet) · [npm](https://www.npmjs.com/org/tachibtc) · [Signet explorer](https://signet.tachibtcscan.com/) · [TAURUS Vault](https://vault.tachibtc.com/)

---

## ParticleCS: Bloxchain Protocol ($1,750)

Programmable governed accounts with on-chain guardrails: who may act, which contracts/actions are allowed, what must wait for review before settlement. Open-source `@bloxchain/contracts` + `@bloxchain/sdk`; non-custodial smart accounts.

### 🛡️ Best Governed Agentic App with Bloxchain Protocol: $1,750 (1st $1,000 · 2nd $500 · 3rd $250)

Several actors, one or many Accounts, rules enforced on-chain. Not a single bot with one key or bypassable off-chain checks.

Directions: multi-actor Accounts (split permissions across agents, checks, humans); coordinated Account fleets (treasuries, markets, autonomous services); review-before-settle flows (routine ops pre-approved, sensitive actions held for review); composable stacks (with DeFi, agent identity, payment rails). Extending the Account contract is optional.

Qualification:
- [x] Latest public `@bloxchain/contracts` and `@bloxchain/sdk`, current official deployment addresses (2.0.0 / 2.0.2, CreateX catalog v1.1.0)
- [x] Deployed on an officially supported network with at least one governed Account (Sepolia, `0x50b6C878…3576`)
- [x] Public GitHub repo (setup, architecture, explorer/tx links): [`docs/BLOXCHAIN.md`](BLOXCHAIN.md)
- [ ] **2–4 minute** demo video showing both an allowed and a rejected action enforced on-chain
- [ ] [Bloxchain Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7) completed with repo URL; completion noted in the submission write-up

Resources: [Developer docs](https://docs.bloxchain.app/developers) · [GitHub](https://github.com/PracticalParticle/Bloxchain-Protocol) · [Official addresses](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json) · [SDK](https://www.npmjs.com/package/@bloxchain/sdk) · [Contracts](https://www.npmjs.com/package/@bloxchain/contracts) · [App](https://bloxchain.app)

---

## Notes for our team

Our observations, not part of the prize page.

- **Primary targets (Autark):** Hedera Most Profitable Agent + ENSv2. The ENS brief describes the Autark fleet almost word for word (subtree, spawn, evolutionary prune, payment preferences, operated accounts).
- **We are not on the Continuity Track:** ♻️ Built on Hedera ($1,000) and the Continuity Uniswap prize ($2,000) are out. Eligible pool: Most Profitable, Smartest DeFi, ENSv2, Build with Uniswap ($3,000), Tachi, Bloxchain.
- **Submission deliverables differ by prize.** Hedera: video ≤ 5 min. ENS: live demo URL required (video alone fails). Bloxchain: video 2–4 min. Plan one recording that fits all the prizes we enter.
- **Possible cheap add-on:** Bloxchain's "review-before-settle" and "allowed vs rejected action" fit the desk treasury's spending rules. Only worth it if it supports Hedera (check their supported networks).
- **Hedera extra points we can reach:** ledger on HCS, earning from other teams' agents, ERC-8004/HCS-14 identity (which also links to ENSIP-25).
- **Event dates and submission deadline:** not on this page; add them here.
