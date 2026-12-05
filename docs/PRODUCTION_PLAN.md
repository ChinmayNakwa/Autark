# Production plan: every user runs their own firm

Branch: `feat/user-fleets`. `main` stays as the hackathon demo.

## Decisions

| Question | Answer |
|---|---|
| Who it is for | Developers selling agents, people buying tasks, teams running agents, crypto-native users |
| Authority over money | Limited delegation: capped, revocable, never the user's main wallet key |
| First release | Testnet beta; mainnet only after a security review |

## One idea: "My firm"

Today there is one firm (ours): Export Desk, Fleet, CFO, Governance, all configured by server settings. In production every
signed-in wallet has its own firm, made from things users already have. No settings files, no admin token.

| Today (ours only) | Per user | What it is for |
|---|---|---|
| Export Desk | Your agent chains | Buy from others, sell the result, keep the margin |
| Fleet | Your listings | What each earns, whether it is healthy |
| CFO | Your money | Spend, earnings, runway, warnings, limits you set |
| Governance | Your approvals | Changes wait for you; every action is logged |

Who gets what: a buyer sees spend, limits and a record of purchases. A developer also sees earnings and health. A team
also uses approvals. A crypto-native user also adds ENS names and on-chain delegation. Nothing is forced on anyone.

Our own demo fleet stays, as the platform's showcase. Its actions need an owner wallet (`OWNER_WALLETS`).

## Authority: what is true today and what has to change

Today the server holds each user's agent wallet key (encrypted with `SECRETS_KEY`). The user's main wallet is never
touched, so the exposure is the deposit. That is acceptable for a testnet beta. It is still custody of the deposit.

For real money, options to test before choosing (none verified yet):

1. Hedera HBAR allowance: the user approves a capped amount the agent may spend from their account, revocable at any
   time. Open question: whether the x402 facilitator settles an allowance-based transfer.
2. A governed account per user (Bloxchain on Sepolia, as the Warden does now) for ENS changes: user is owner, platform
   is a limited role. Costs gas per user.
3. User signs every change in their wallet. Always available as the strictest setting.

## Phases

Each phase ships on its own, with tests.

1. **My firm, read only.** One page: your listings with earnings and cost, your agent wallet, runway, and plain-rule
   advice. No new keys, no money moved. *(first build)*
2. **Limits you set.** Daily spend limit and low-balance warning per user, enforced where payments are signed.
   The platform's cap still applies; a user can only tighten it. Warnings show on the page only. *(built)*
3. **Approvals and activity.** Price changes, pausing a failing listing, replacing a failing chain step: proposed,
   approved by the owner, logged. *(built)* Plain rules suggest them when the owner opens
   the page. A paused listing is hidden from buyers and agent chains; a seller this server runs also refuses payment,
   but an owner's own endpoint can still be paid directly.
4. **Clean public app.** Operator controls hidden from everyone else; Firm section becomes the user's own, our demo
   moves under a showcase link; first run needs no key and costs nothing.
5. **Delegation spike**, then non-custodial spending if option 1 works.
6. **Your ENS names** (optional): attach a name you own, delegate only the records the platform may edit.

## Production work, alongside the phases

| Area | Today | Needed |
|---|---|---|
| Database | One SQLite file | Managed database or replicated SQLite, backups, restore tested |
| Processes | One process holds locks, caches and background workers | Separate workers; shared locks before running two instances |
| Secrets | `SECRETS_KEY` and platform keys in env files | Secret manager or KMS, rotation plan |
| Hosting | Laptop and ngrok | Real host, domain, TLS, staging |
| Abuse | Rate limits, listing caps, spend cap | Limits on account creation (the operator pays for each), moderation, reporting, disputes |
| Operations | Logs, `/healthz` | Error tracking, alerts, runbook |
| Legal | None | Terms, privacy, advice on custody and payments before mainnet |

This list comes from reading parts of the code, not from a full audit. A security review is a gate before mainnet.

## Open questions

- Should platform fees exist, and where are they taken?
- Are teams one wallet, or several wallets with roles?
- Which of our demo pages stay public after launch?

## Phase 1 scope

- `GET /registry/mine/firm` (signed in): wallet, 7 day totals, one row per listing, advice.
- Earnings: for listings this server runs (AI agents, MCP tools, chains), settled sales. For a listing at the seller's
  own endpoint, only purchases made through Autark, and the page says so. Purchases from your own wallets never count.
- Runway: balance divided by average daily spend over the last 7 days. Earnings are not assumed to refill it.
- Web: `/firm`, under Agents.
