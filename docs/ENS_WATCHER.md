# ENS status watcher: an agent's own books decide whether its name can be hired

Each agent publishes its status (`active`, `paused` or `insolvent`) to the fleet's HCS topic `0.0.11732843`. The
watcher copies the latest one onto the agent's ENS name as the `agent-status` text record on Sepolia. Anyone resolving
the name, including this marketplace's own payment check, then refuses to pay a paused or insolvent agent before
signing anything.

Code: `apps/api/src/registry/watcher.ts`. Tests: `apps/api/tests/ensWatcher.test.ts`.

## Rules

- **Only the fleet's own messages count.** The topic has no submit key, so anyone can post to it. Only messages paid
  for by `HCS_LEDGER_PUBLISHERS` are read (default: the operator `0.0.11684180`, which publishes the desk's events).
  The CFO's runway forecast reads the topic through the same filter.
- **A pause is written at once.** A switch back to `active` waits 5 minutes after the name's last change, so an agent
  hovering near a threshold doesn't cost a Sepolia transaction every minute.
- **`replaced-by:<name>` is never overwritten:** a person sets it. The name is read again just before each write, so a
  change made since the last fleet read isn't undone.
- **Every write is simulated first**, then signed with `ENS_ADMIN_KEY` (the owner of the fleet's resolver) and logged
  with its transaction. A write costs about 55k gas.

It runs every `ENS_WATCH_INTERVAL_SEC` (60 s) whenever ENS sync, `ENS_ADMIN_KEY` and `ENS_RESOLVER` are set.
`ENS_WATCH=0` turns it off.

- `GET /registry/ens/watcher`: the last pass and every write.
- `POST /registry/ens/watcher/run` (with `x-admin-token`): a pass now.
- The Fleet page (`/fleet`) shows both under "Status from the agents' own books".

## Live drill (2026-12-05)

| Time (UTC) | What happened | Record |
|---|---|---|
| 11:01:54 | Drill: a `paused` status for `brief.autark.eth` published to HCS | HCS #8 |
| 11:02:35 | Watcher wrote `active → paused` to the name | [Sepolia tx](https://sepolia.etherscan.io/tx/0xd71eeb40fcd97b2f2293822b1c3aee6bce1cb9a03c62e66f4dbe31b7747028bf) |
| 11:05:05 | A hire of the desk was refused before anything was signed: "brief.autark.eth cannot be hired: status is paused" | paid 0 |
| 11:05:11 | The desk's real status (`active`, from its books) published again | HCS |
| 11:08:25 | Watcher wrote `paused → active` once its 5-minute wait was over | [Sepolia tx](https://sepolia.etherscan.io/tx/0x7552b9a03fe1bd205cbcb225dc761ae4046cd3ca1ca3fc2c6c171051489bb423) |

The HCS topic keeps the drill's `paused` messages permanently.

The drill also found a hole in the payer's ENS check. `scripts/desk-demo.ts`, run from the repo root, opened
`data/autark.db` relative to the root instead of the API's database. That copy held no fleet names, and the check only
ran for listings recorded as fleet members, so two hires went through while the name said `paused`. Two fixes:

- A relative `DB_PATH` now resolves against `apps/api`, wherever the process starts (`apps/api/src/db.ts`).
- With ENS on, a process that has not read the fleet yet reads it before paying anyone, and matches the listing's id
  against the names it read even when the listing isn't in its own database. If the fleet can't be read and no earlier
  read is stored, the payment is refused unsigned.

Checked live from an empty database: the real payee passes, and a swapped payee is refused with "brief.autark.eth
names 0.0.11710368 as its payee, but this listing pays 0.0.999; nothing was signed". Before the fix, both passed
unchecked. A process started with ENS off (no `ENS_PARENT_NAME` / `SEPOLIA_RPC`) still skips the check by design.
