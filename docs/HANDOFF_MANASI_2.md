# Handoff 2: Manasi (after PR #1)

Hi Manasi. [PR #1](https://github.com/ChinmayNakwa/AI4LIFE/pull/1) (`fix/review-blockers`) builds on your Hedera port. It fixes what the review found in your code, gives each signed-in user's agent its own Hedera account, and puts the honest sellers on ENS. ENS now decides who a fleet seller's listing pays. This note covers what changed in your area, what you need to know before touching sellers or payees, and what's next for the Most Profitable prize.

The first handoff ([HANDOFF_MANASI.md](./HANDOFF_MANASI.md)) still holds for the working agreement and the prize checklist.

---

## 1. Please review these first (your code, changed)

| Commit | What and why | Files |
|---|---|---|
| `034406e` | **Replay key from the signed bytes.** It came from `payload.transactionId`, a field the payer writes and nothing checks. The settle fallback then served output whenever that id was SUCCESS on the mirror, so a buyer could name any successful testnet tx and get output free. Now `replayKey` reads the id out of the signed transaction, and `findSettledTransfer` accepts a mirror record only if it credits `payTo` at least the asked amount of the asked asset. | `rail-hedera/src/replay.ts`, `mirror.ts`, `paidRoute.ts` |
| `3ca1e62` | **Paid routes keep the SQLite replay guard** (the in-memory one forgot replays across restarts). The rail's `paidRoute` takes an injectable `resourceServer`. The payer now comes from the facilitator's verify, so per-payer chain limits work again. | `rail-hedera/src/paidRoute.ts`, `api/src/x402/paidRoute.ts` |
| `f225cdc` | **The run budget no longer leaks.** A non-OK answer, or an unknown outcome, used to keep the reservation forever. Now the amount stays held until the signed transfer expires (180 s), then the mirror decides: landed means spent, not landed means back to the run. | `rail-hedera/src/safePayer.ts` (+ tests driving real signed transfers) |
| `8710212`, `84b34ec` | An agent wallet never signs as the shared buyer. The spend cap shows in the web again, and the shared cap counts only the buyer's own rows. | `api/src/agents/wallet.ts`, `x402/spendCap.ts` |
| `8cae83b` | Amounts show in HBAR with 8 decimals everywhere in the web app. | `apps/web` |

Tests: 361 API, 63 core, 26 rail-hedera, 23 ENS, all passing; typecheck clean.

---

## 2. What changed that your code now depends on

**`PAYMENT_ASSET` is HBAR** (`0.0.0`, 8 decimals, symbol HBAR). Prices are in tinybars: fx-rates is `1000` = 0.00001 HBAR.

**`SafePayer`** (`apps/api/src/x402/safePayer.ts`)
- `new SafePayer(privateKey, cap?, accountId = BUYER_ACCOUNT_ID, address?)`. Passing `accountId = null` gives a payer that refuses every payment, writing a `refused` ledger row and signing nothing.
- `call()` refuses before signing in two cases: there is no Hedera account, or the ENS check fails (§3). The `CallResult` shape is unchanged.

**Agent wallets are real Hedera accounts now** (`apps/api/src/agents/wallet.ts`)
- The operator (`HEDERA_OPERATOR_ID/KEY`) creates one per user with the agent's ECDSA key as alias (`createAgentAccount`). The account id lives in `users.agent_account_id`.
- Users fund it from HashPack: `POST /agent/fund-tx` returns an unsigned transfer for HashPack to sign.
- `withdraw` is a `TransferTransaction` signed by the agent key, with the operator paying the fee. The tx id is stored so the existing unknown-outcome resolver settles it.
- A signed-in run, or a chain listing, needs that account first (400/409 with a clear message).

**Sign-in with a Hedera account** (`apps/api/src/auth/hedera.ts`): HashPack signs `"\x19Hedera Signed Message:\n" + len + message`. The API checks it against the account's single key from the mirror (ED25519 or ECDSA).

**Database** (migrations run on start): `users.agent_account_id`, and a new table `ens_names` that records which listing each ENS name drives.

---

## 3. Important: fleet sellers are now governed by ENS

Six of your sellers each have a name under `autark.eth` on Sepolia:

| Name | Listing | Payee | ERC-8004 agent (Hedera) |
|---|---|---|---|
| `fx.autark.eth` | fx-rates | 0.0.11710369 | #259 |
| `city.autark.eth` | city-info | 0.0.11710370 | #260 |
| `sentiment.autark.eth` | sentiment | 0.0.11710373 | #261 |
| `scraper.autark.eth` | shelf-scraper | 0.0.11710374 | #262 |
| `hindi.autark.eth` | hindi-summary | 0.0.11710372 | #263 |
| `brief.autark.eth` | travel-brief | 0.0.11710368 (+ its spending wallet 0.0.11710371) | #264 |

**How it works** (`apps/api/src/registry/ens.ts`):
1. **Every minute the API reads the fleet** through the ENS Universal Resolver. A healthy name moves its listing to whatever it says (payee, price, endpoint); the listing is then probed again.
2. **Before paying a fleet member,** `SafePayer` checks the name (cached 30 s). It refuses, signing nothing, if:
   - the name's records disagree with each other
   - the status is not `active`
   - the payee is not the listing's
   - the payee never signed its consent to the name (ENSIP-28)
3. **If Sepolia can't be read,** the last sync decides.

**What this means for you:**
- **Changing a fleet seller's payee, price or endpoint in code is not enough.** The name still says the old values, so payments get refused (or the listing gets moved back). After such a change, ask Chinmay to re-run `npm run ens:register -w @autark/api`.
  - It takes the payee, price and asset from each seller's own 402, so your code is the source.
  - The new payee account must have its key in `apps/api/.env` (`FX_PRIVATE_KEY` etc.), because the account signs its own consent.
- **Adversarial sellers and other listings are not in the fleet** and behave exactly as before.
- **`agent-status` already exists on each name.** Your solvency work can drive it: a name whose status is `paused` or `insolvent` is refused before signing. Chinmay's watcher (planned, not built yet) will flip it from your HCS status events, so the event shape in PLAN_OUR_SIDE §5 is the contract between you.
- **For the Export Desk:** it should find suppliers by name, not by id:
  ```ts
  import { resolveAgent } from "@autark/ens";
  const a = await resolveAgent(sepoliaClient, "fx.autark.eth"); // a.endpoint, a.context.price, a.payTo, a.problems
  ```
  Or keep using the marketplace listing: for fleet members it already follows the name, and `SafePayer` already runs the check.

**Hedera extra point: ERC-8004 identity is done.** Each seller registered itself in the ERC-8004 identity registry on Hedera testnet (`0x8004A818BFB912233c491871b3d84c89A494BD9e`), from its own payee account. Its registration file names its ENS name, and the name names its registry entry back (ENSIP-25). You can cite it in the Most Profitable submission. HashScan: https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e

**See it:** the **Fleet** page (`/fleet`) shows each name's records, accounts, registry entry, sales, and every payment the ENS check stopped.

---

## 4. Setup after pulling

```bash
git checkout main && git pull        # once PR #1 is merged
npm install
```

New in `apps/api/.env` (all listed in `.env.example`):
- `ENS_PARENT_NAME=autark.eth` and `SEPOLIA_RPC=https://ethereum-sepolia-rpc.publicnode.com`: turn the ENS sync on. Reading needs no key. Without them, everything works as before with no ENS checks.
- `ENS_RESOLVER=0x3845FF1E969Bf67a2753BD3D6C60A21F59202311`: the fleet's resolver, only for the Fleet page link.
- `ENS_ADMIN_KEY`: only for writing records. Chinmay holds it; you don't need it.

Web: HashPack sign-in needs `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` in `apps/web/.env.local` (free from cloud.reown.com). MetaMask sign-in works without it.

---

## 5. Scripts for testing on testnet

| Command (from `apps/api`) | What it does |
|---|---|
| `sh scripts/dev/live-run.sh "Convert 100 USD to EUR"` | Anonymous run with the shared buyer; prints each purchase and HashScan tx. Spends a little testnet HBAR. |
| `npx tsx scripts/dev/live-hedera.ts signin\|account\|fund <tinybars>\|status\|withdraw\|run` | The HashPack flow without a browser (the buyer account stands in for HashPack). |
| `npx tsx scripts/dev/ens-tamper.ts addr\|repoint <label> <0.0.x>` | Attack drills on a name (needs `ENS_ADMIN_KEY`). Undo with `npm run ens:register`. |

Results of the drills already run:
- **Swapping only fx's payment address:** refused unsigned.
- **Repointing fx to an account that never consented:** the listing did not move, and payment was refused unsigned.
- **Restoring the name:** fx-rates paid again.

---

## 6. Not done yet

- **HashPack in a real browser:** waiting on the WalletConnect project ID. The flow is tested only by script.
- **ENS endpoint records point at `http://localhost:4021`:** they must be re-written with a public URL (`ENS_ENDPOINT_BASE`) before other teams can hire the fleet by name. This matters for your third-party revenue.
- **Your prize work, unchanged from handoff 1 §5:** Export Desk, HCS ledger and status events, solvency rules, Firm page, third-party revenue, paid inference.

**Open questions for you:** answered in [HANDOFF_CHINMAY.md](./HANDOFF_CHINMAY.md)
- [x] The HCS status event shape (`{ v:1, ts, agent, kind:"status", status, runwayHours, balanceUnits }`): still good? **Yes** — desk publishes this; Chinmay's watcher can drive `agent-status` on ENS.
- [x] Should the Export Desk join the fleet (`desk.autark.eth`) once it sells? **Yes** — please register when convenient; today events use `brief.autark.eth`.
- [x] Any seller payees you plan to change: **none**.
