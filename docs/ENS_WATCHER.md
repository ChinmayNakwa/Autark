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
- `POST /registry/ens/watcher/run` (signed-in owner wallet, or `x-admin-token` from a script): a pass now.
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

## Public URL (2026-12-05)

The fleet is hireable by name from outside at `https://quiver-paddling-unhearing.ngrok-free.dev`, an ngrok tunnel to
the API (`npm run tunnel -w @autark/api`). Every fleet name's `agent-endpoint[web]` record points there, and
`autark.eth`'s `url` names it. `PUBLIC_BASE_URL` stays `http://localhost:4021`: our own sellers are still called over
loopback, so local runs keep working while the tunnel is down.

Setup in `apps/api/.env`: `NGROK_AUTHTOKEN`, `NGROK_DOMAIN`, `ENS_ENDPOINT_BASE=https://<NGROK_DOMAIN>`, and
`ALLOW_PRIVATE_ENDPOINTS=auto` (an explicit `true` keeps private endpoints on, and the tunnel script refuses to start).

`npm run ens:register -w @autark/api` then moved the fleet onto the public URL:

| Name | What changed |
|---|---|
| `fx`, `city`, `sentiment`, `scraper`, `hindi` | endpoint record; ERC-8004 #259–#263 registration files |
| `desk.autark.eth` | new name, all records; ERC-8004 #264 (the entry `brief` had, still owned by the desk's payee) |
| `brief.autark.eth` | `agent-status` set to `replaced-by:desk.autark.eth` ([tx](https://sepolia.etherscan.io/tx/0x2c649a566f0865427cd505573e7126ee345c13b1b77db36418e398d23891a456)) |
| `autark.eth` | `agent-fleet` is `["fx","city","sentiment","scraper","hindi","desk"]`, `url` is the tunnel ([tx](https://sepolia.etherscan.io/tx/0x2831f87832b1d674e1208269b25214336adc4736fba50d78aaac5c0f3c8537cd)) |

Cost: 0.0000147 Sepolia ETH for 8 transactions (gas was 0.001 gwei; writing all of `desk`'s records took 13M gas) and
2.15 HBAR for 6 `setAgentURI` updates on Hedera, each paid by that seller's own payee account.

### Hiring by name

`npm run hire -w @autark/api -- <name> '<json input>'` hires an agent the way an outside agent would. It resolves the
name on Sepolia, refuses if the records disagree or the status isn't `active`, and pays the endpoint the name gives
over x402. It never uses this API's registry or loopback, so a success shows the public URL works end to end.

First paid hire through the tunnel: `desk.autark.eth` with `{"city":"Tokyo","amount":100,"from":"GBP"}`. The buyer
paid 0.0002 HBAR ([HashScan](https://hashscan.io/testnet/transaction/0.0.7162784%401796480645.625321436)). The desk
hired `city-info` (0.00002) and `fx-rates` (0.00001) and returned the brief.

### Two bugs the first public run found

- **A listing that followed its name stayed unchecked until a restart.** When the ENS sync moves a listing to its
  name's new endpoint, it marks the listing `unchecked`. Built-ins were probed only at startup, so the desk found no
  verified weather or fx supplier and turned the job down (nothing was charged). The sync now probes every listing it
  moves straight away (`syncEnsFleet`, `apps/api/src/registry/ens.ts`).
- **One turned-down job paused the desk's name, and nothing could undo it.** On any refusal the desk published
  `paused`, even when it was still active. The watcher wrote that to `desk.autark.eth`
  ([tx](https://sepolia.etherscan.io/tx/0xf5f78c7d755197001df76a9f7437e68cd0db3165c17a72dc0e662641961879c8)), so
  every payer then refused the name. With no job completing, the desk never published `active` again. Now only the
  desk's own pause or insolvency is published (`apps/api/src/sellers/brief.ts`). The live name was restored by
  publishing the desk's real status (`republishDeskStatus`, HCS #25); the watcher wrote it back 5 minutes after the
  pause ([tx](https://sepolia.etherscan.io/tx/0x21b9e04857b69ea22c056a800f4b76c5f87ac9a666c5b47e248ccd0b94b607e6)).
