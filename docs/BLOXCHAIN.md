# Bloxchain Warden (Sepolia)

ParticleCS **Best Governed Agentic App** ($1,750). Autark runs two governed Bloxchain **BasicAccounts** on Sepolia,
both minted from the official `BasicFactory` (`@bloxchain/sdk` 2.0.2, `@bloxchain/contracts` 2.0.0) and both built on
one package, [`packages/governance`](../packages/governance):

| Warden | Governs | Outcomes shown on-chain |
|---|---|---|
| [Treasury Warden](#treasury-warden-weth-allowlist) | token transfers out of a treasury account | allowed, rejected |
| [Fleet ENS Warden](#fleet-ens-warden-the-fleets-ens-records) | the fleet agents' edits to their `*.autark.eth` records | allowed, **held for a person**, rejected (by Bloxchain and by ENS) |

Hedera desk / HCS / CFO are untouched by both.

## Shared code: `packages/governance`

| File | What |
|---|---|
| `src/env.ts`, `src/clients.ts` | load `apps/api/.env`, Sepolia clients |
| `src/sign.ts` | `signRequestAndApprove`: any role's key signs a new meta-transaction (contract builds the digest, we sign the hash); `signAsOwner` wraps it. The treasury demo signs with the owner key, the ENS Warden with its agent key |
| `src/ens-warden.ts` | the ENS Warden's whole policy as data: functions, roles, grants |
| `src/state.ts` | the treasury Warden's local state file (`.warden-state.json`, never committed) |

The ENS Warden's chain side and API routes live in `apps/api/src/warden/`, because they write the Governance log and
serve `/governance`.

## Safety

| Do | Don't |
|---|---|
| Treasury Warden: use a **separate** `BLOXCHAIN_DEPLOYER_KEY` | Rotate `ENS_ADMIN_KEY` |
| ENS Warden: only **add** scoped resolver grants to the account | Revoke ENS roles on `*.autark.eth` |
| Keep `packages/governance/.warden-state.json` and `apps/api/.env` local | Commit private keys / state file |

The ENS Warden's Bloxchain `OWNER` is the ENS admin key, because that key owns the records being governed: it signs the
approvals and cancels of held requests. Setup rotates nothing and revokes nothing; it grants the Warden account three
scoped roles on the resolver.

---

## Treasury Warden: WETH allowlist

A fresh account refuses everything; after the owner whitelists WETH and grants roles, a governed WETH `transfer` runs,
and the same call to any other token is refused on-chain.

| | |
|---|---|
| Warden account | [`0xF68CFa32241Fe4582151f842bF97B7D067f29D86`](https://sepolia.etherscan.io/address/0xF68CFa32241Fe4582151f842bF97B7D067f29D86) |
| Mint | [`0xf831…9e15`](https://sepolia.etherscan.io/tx/0xf831926d4e8186d8b791c4a5b6a4da029507010c9d30621c590323bcec859e15) |
| Allowed WETH transfer | [`0xecd3…1b5b`](https://sepolia.etherscan.io/tx/0xecd38604b4a906d02f050dc38a75c33dffb1e95e8cb4c27661ab8208befb1b5b) |
| Owner (deployer) | `0xb6fad021D9F17AEE064e11bE61834ed8Ab20F6cC` |

```bash
# apps/api/.env: MetaMask key for the funded Sepolia deployer (never commit)
BLOXCHAIN_DEPLOYER_KEY=0x...

npm run blox:mint   # BasicFactory → BasicAccount (~77M gas on Sepolia; skips eth_call preflight)
npm run blox:demo   # reject → whitelist+grants → allowed WETH transfer → reject other token
```

What the demo proves:

1. Fresh account refuses a transfer (`NoPermission`)
2. Guard whitelist + OWNER/BROADCASTER role grants
3. Allowed governed WETH `transfer` → inner `COMPLETED`
4. Same call to non-whitelisted USDC → `TargetNotWhitelisted`

---

## Fleet ENS Warden: the fleet's ENS records

The fleet's agents do not edit their ENS names with a bare key. They go through the Warden, which decides *how* a change
happens (at once, held for a person, or refused), while ENS decides *which* records the account may touch at all.

- Warden account: [`0x50b6C87848697056736b38712C84C3fFc1df3576`](https://sepolia.etherscan.io/address/0x50b6C87848697056736b38712C84C3fFc1df3576)
- Fleet resolver: [`0x3845FF1E969Bf67a2753BD3D6C60A21F59202311`](https://sepolia.etherscan.io/address/0x3845FF1E969Bf67a2753BD3D6C60A21F59202311) (ENSv2 PermissionedResolver for `*.autark.eth`)
- Code: `packages/governance/src/ens-warden.ts` (policy), `apps/api/src/warden/` (chain side, API view),
  `apps/api/scripts/warden-setup.ts`, `apps/api/scripts/warden-demo.ts`.
- UI: the **Warden** section of `/governance`: the rules, the requests held on the account with Approve / Cancel, and
  every outcome in the allowed / held / rejected log with its Etherscan link.

### Who holds what

| Key | Bloxchain role | Can |
|---|---|---|
| ENS admin key | `OWNER` | sign approvals and cancels of held requests; configure the account |
| Warden agent key | `FLEET_AGENT` (runtime role) | sign routine `setText` edits; *request* a `setAddress` (payee) change |
| Warden broadcaster key | `BROADCASTER` | submit the signed meta-transactions (pays gas) |
| Warden recovery key | `RECOVERY` | stored, unused |

On the ENS side, the resolver grants the Warden account `setText` on `description` and `agent-endpoint[web]`, and
`setAddress` on the Hedera payee record (coin type 2147483944). It holds **no** role on `agent-fleet`, the fleet list.

### The rules, and who enforces each

| Attempt | Outcome | Enforced by |
|---|---|---|
| Agent edits a routine record | **allowed**, at once | Bloxchain: `setText` on the resolver is whitelisted, agent signs request-and-approve, broadcaster submits; ENS role on that key |
| Agent changes a payee address | **held** | Bloxchain: the agent holds only `EXECUTE_TIME_DELAY_REQUEST` on `setAddress`; the owner's signature approves or cancels (24 h time lock on the direct path) |
| Agent changes a payee without review | **rejected** on-chain | Bloxchain: `setAddress` was registered with no request-and-approve action, so no role can hold it (`NoPermission`) |
| Agent rewrites the fleet list | **rejected** on-chain | ENS: the account runs it, the resolver reverts `EACUnauthorizedAccountRoles`, the record ends `FAILED` |
| Any other contract or function | **rejected** on-chain | Bloxchain: target not whitelisted for that selector |

### Live on Sepolia (2026-12-05)

| What | Record | Transaction |
|---|---|---|
| Mint (76.7M gas) | | [0x7811dad0…](https://sepolia.etherscan.io/tx/0x7811dad0f84a0dfc4308af73c8c6fc5730f3ed2489ea4e124b770361c6b28463) |
| Guard batch: register `setText` / `setAddress`, whitelist the resolver | #2 | [0xc7d290d8…](https://sepolia.etherscan.io/tx/0xc7d290d8cc7a97859127f964c2584208df9e4f91a79a530bd2c0e788dfab7101) |
| Role batch: `FLEET_AGENT` and its grants | #3 | [0x5b489ee4…](https://sepolia.etherscan.io/tx/0x5b489ee4c29540a225ddff9bea4ffa10739c6522440ad41cbe0022a895bd0944) |
| ENS grants to the account | | [description](https://sepolia.etherscan.io/tx/0x9a62f9ff92f59341a9368b33a5c814708bbd8e094426b4d3d718bd17b91780ee) · [endpoint](https://sepolia.etherscan.io/tx/0x392bf36534c4830a2425edb50e0610ba2562ed7b84b5444101e37cd3b70706dd) · [payee](https://sepolia.etherscan.io/tx/0xc6e723c0627af92b19b0d86987daf2f9151a3ad34977b37b8a868d0d23ef9f30) |
| **Allowed**: agent edits `desk.autark.eth` description | #4 COMPLETED | [0x2059c93c…](https://sepolia.etherscan.io/tx/0x2059c93c7d66fa6a9037eeb972c7cc207d9e799a57f6fb201a6a779b7b606133) |
| **Rejected by ENS**: agent tries to add `attacker` to `agent-fleet` | #5 FAILED | [0xce3074ff…](https://sepolia.etherscan.io/tx/0xce3074ff61d2d29459f3484ec7dce60a63262ee8dbed858cf58b014c9ae5620d) |
| **Rejected by Bloxchain**: payee change to `0x…dEaD` without review | reverted `NoPermission` | [0x9f20fdb6…](https://sepolia.etherscan.io/tx/0x9f20fdb6c39ba36c10a711b1bf0699b5c0ef22875f27c01d053ed35d0d533b86) |
| **Held → approved**: payee change that keeps fx's payee | #6 | [request](https://sepolia.etherscan.io/tx/0xe231295f40a3f95143b2bb046d83b948737f75ee61226faaa20c24d13e80bbdd) → [owner approves, COMPLETED](https://sepolia.etherscan.io/tx/0x4517b0e2ad41ccfbe0cc93472f9b1b15a0280aaf00af8770a3da091e87357686) |
| **Held**: payee change of `fx.autark.eth` to `0x…dEaD` | #7 PENDING | [request](https://sepolia.etherscan.io/tx/0xa22ad2483316747bc2cf062784d01d815d495198109ba0526663290ed40f6a83): left for a person to cancel on `/governance` |
| **Held → cancelled** through the API route | #8 CANCELLED | [cancel](https://sepolia.etherscan.io/tx/0x674fdb34782e47de1263cd4db946e51c2d8e8607d44b28e07a03ca78f67fd0c2) |
| **Allowed**, signed with the shared `signRequestAndApprove` | #9 COMPLETED | [0x7929a339…](https://sepolia.etherscan.io/tx/0x7929a3398e929b1fd77469378ba211e48907ad0513e802ae549e5b6b2b48b7b9) |

Cost: about 0.000047 Sepolia ETH of gas for all of the above (Sepolia gas was ~0.0006 gwei), plus 0.015 ETH moved
from the ENS admin key to the broadcaster and agent keys to pay their gas.

### Run it

```bash
npm run blox:ens:setup              # mint + configure; safe to rerun, sends only what is missing
npm run blox:ens:demo               # allowed, ens, bloxchain, approve, held (or name one step)
npm run blox:ens:demo -- cancel 7   # cancel a held request from the command line
```

`blox:ens:setup` generates `WARDEN_BROADCASTER_KEY`, `WARDEN_AGENT_KEY` and `WARDEN_RECOVERY_KEY` into `apps/api/.env`
(never printed) and writes `WARDEN_ACCOUNT`. The API reads the account on each `/governance` load (cached 15 s).

---

## Video (2–4 min, or a chapter of the combined Autark video)

1. Treasury Warden: `npm run blox:demo`: the refused transfer, then the allowed WETH transfer, then the refused USDC one.
2. `/governance` → Warden section: the ENS Warden account on Etherscan, the five rules.
3. `npm run blox:ens:demo -- allowed`: the description changes on ENS; the log shows **allowed**.
4. `-- ens` and `-- bloxchain`: two refusals, one by ENS (record FAILED), one by Bloxchain (reverted tx).
5. `-- held` (or the standing #7): the payee change appears under **Held on-chain**; press **Cancel**; the record ends
   CANCELLED on-chain.

## Prize checklist

- [x] `@bloxchain/sdk` + `@bloxchain/contracts` + official Sepolia catalog
- [x] Mint ≥1 governed Account (two)
- [x] Allowed + rejected on-chain (and held for a person, approved and cancelled)
- [ ] 2–4 min video of allow + reject (or chapter in the combined Autark video)
- [ ] [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7); our notes are in root [`FEEDBACK.md`](../FEEDBACK.md)

## What is not done

- The ENS admin key still holds root roles on the resolver, so it can write without the Warden. The production step is
  to move those roles to the Warden (or a second governed account) and drop them from the key; the status watcher and
  the spawn / prune executors would then write through it too.
- The fleet's spawn / prune proposals (`docs/GOVERNANCE.md`) are approved in our own queue, not through Bloxchain.

## Resources

- https://docs.bloxchain.app/developers
- https://docs.bloxchain.app/get-started/sdk-first-governed-action
- https://github.com/PracticalParticle/Bloxchain-Protocol
- https://www.npmjs.com/package/@bloxchain/sdk
