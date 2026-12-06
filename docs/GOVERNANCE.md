# Governance: the fleet spawns and prunes itself on ENS, after a person approves

The fleet under `autark.eth` changes shape from its own books, but no name is written on its own say-so. A loop in the API
proposes changes, each proposal waits on `/governance` for a person, and approving re-checks it against the chain before
anything is written. This is our own review queue. The agents' own record edits go through the Bloxchain Warden instead
(see [`BLOXCHAIN.md`](./BLOXCHAIN.md)): routine edits run at once, payee changes are held on-chain for the owner.

Code: `apps/api/src/fleet/` (`loop.ts` plans and executes, `governance.ts` is the queue, `sellerStatus.ts`,
`childDesk.ts`, `ensWrite.ts`, `accounts.ts`). Page: `apps/web/app/governance/page.tsx`.

## The loop

Every `GOVERNANCE_INTERVAL_SEC` (first pass 20 s after start), while the ENS watcher is on:

1. **Expire** pending proposals older than `PROPOSAL_TTL_HOURS`.
2. **Sellers publish their own status.** Each fleet seller's wallet balance is read; below `SELLER_FLOOR` it is
   `insolvent`, otherwise `active`. A status goes to the HCS topic only when it changed, and the ENS watcher copies it
   onto the seller's name exactly as it does the desk's. Desks (the main one and spawned children) publish from their books.
3. **Prune.** A name insolvent for `PRUNE_AFTER_MIN` gets one proposal:
   - **repoint** to the best replacement: same category and schemas, verified 402, not a demo bad actor, not already
     behind a fleet name, and a payee whose key we hold (the name's new payee must sign ENSIP-28 consent);
   - **retire** (drop the label from the fleet list) when there is no such listing.
4. **Spawn.** When the desk has `SPAWN_AFTER_JOBS` paid jobs since the last spawn proposal, holds the seed plus
   `SPAWN_RESERVE`, is active, and has fewer than `SPAWN_MAX` children, it proposes `desk-N.autark.eth`.

One open proposal per name. The loop never approves anything.

## Approving

`POST /registry/governance/proposals/:id/approve` (owner wallet: sign in on the page; scripts may send `x-admin-token`). The proposal is claimed as
`executing`, then re-checked. If what it was based on no longer holds, it is **rejected** and nothing is written:

| Kind | Re-checked before writing |
|---|---|
| repoint | the name is still insolvent and still in the fleet list; the replacement is verified, not held by another name, has the same payee, holds at least the floor, and our key is its payee's key |
| retire | the name is still insolvent and in the fleet list |
| spawn | the label is free; seeding leaves the desk at least `SPAWN_RESERVE` |

Then:

- **repoint** writes the replacement's records (context, endpoint, status, payee addr, preference, ENSIP-28 consent) in
  one Sepolia multicall, simulated first, and starts a new epoch for the name so the old seller's HCS statuses are never
  copied onto it.
- **retire** rewrites the `agent-fleet` text record without the label.
- **spawn** creates the child's own Hedera account (key encrypted with `SECRETS_KEY`), moves the seed from the desk
  (skipped if a retried spawn already paid it), lists and probes the child at `/sellers/d/<label>/brief` with its own
  payee and its own solvency state, then writes its records and the new fleet list in one multicall and publishes its
  first status to HCS.

Every allowed write, rejection, cancel and failure lands in the log with its Etherscan / HashScan link. The page's
"Allowed vs rejected" table also shows the watcher's status writes and the payment refusals ENS caused.

## Settings (`apps/api/.env`)

| Variable | Default | Meaning |
|---|---|---|
| `SELLER_FLOOR` | `1` | a seller below this is insolvent (asset display units) |
| `PRUNE_AFTER_MIN` | `10` | insolvent this long before a prune is proposed |
| `SPAWN_AFTER_JOBS` | `5` | paid desk jobs since the last spawn proposal |
| `SPAWN_SEED` | `2` | moved from the desk to a new child |
| `SPAWN_RESERVE` | `5` | the desk keeps at least this after seeding |
| `SPAWN_MAX` | `2` | most spawned desks |
| `PROPOSAL_TTL_HOURS` | `24` | a pending proposal expires after this |
| `GOVERNANCE_INTERVAL_SEC` | `60` | loop period |
| `GOVERNANCE_LOOP` | on | `0` turns the loop off |
| `OWNER_WALLETS` | — | extra wallets that may approve, cancel or run a pass from the page, besides the wallet that owns the fleet's ENS name, which is read from the chain |
| `ADMIN_TOKEN` | — | the same for scripts (`x-admin-token`); empty = off |

## A replacement to prune to: the fx-backup standby

No fleet seller had an honest replacement whose payee key we hold, so there is a standby second FX seller
(`fx-backup`, which asks exchangerate-api first). It exists only once its account does:

```bash
npm run fleet:standby -w @autark/api -- fx-backup 2
```

This creates its Hedera account and funds it 2 HBAR from the operator (plus the account-creation fee). Restart the API
so its route mounts and it is probed. If `fx.autark.eth` then goes insolvent for 10 minutes, the loop proposes
repointing it to fx-backup.

## Live (2026-12-05)

The loop's first live pass published `active` for city, fx, hindi, scraper and sentiment (5 HCS messages, under 0.05 HBAR
from the operator) and filed proposal #1, **spawn `desk-2.autark.eth` with 2 HBAR** (the desk had 5 paid jobs and
13.29 HBAR). It is waiting for review. Approving it costs about 2 HBAR from the desk, the account-creation fee, one HCS
message and one Sepolia multicall.

## Tests

`apps/api/tests/governance.test.ts` (planners, queue, epochs, seller statuses, per-agent desk state) and
`apps/api/tests/fleetLoop.test.ts` (repoint and spawn executors against a stubbed mirror, reader and writer).
