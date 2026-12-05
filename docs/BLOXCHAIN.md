# Bloxchain Warden: the fleet's ENS records go through a governed account

ParticleCS **Best Governed Agentic App**. The fleet's agents do not edit their ENS names with a bare key. They go
through a Bloxchain **BasicAccount** on Sepolia, the *Warden*, which decides *how* a change happens (at once, held for
a person, or refused), while ENS decides *which* records the account may touch at all.

- Warden account: [`0x50b6C87848697056736b38712C84C3fFc1df3576`](https://sepolia.etherscan.io/address/0x50b6C87848697056736b38712C84C3fFc1df3576)
  (minted from the official `BasicFactory`, `@bloxchain/sdk` 2.0.2, `@bloxchain/contracts` 2.0.0)
- Fleet resolver: [`0x3845FF1E969Bf67a2753BD3D6C60A21F59202311`](https://sepolia.etherscan.io/address/0x3845FF1E969Bf67a2753BD3D6C60A21F59202311) (ENSv2 PermissionedResolver for `*.autark.eth`)
- Code: `apps/api/src/warden/` (`policy.ts` is the whole policy as data), `scripts/warden-setup.ts`, `scripts/warden-demo.ts`.
- UI: the **Warden** section of `/governance`: the rules, the requests held on the account with Approve / Cancel, and
  every outcome in the allowed / held / rejected log with its Etherscan link.

## Who holds what

| Key | Bloxchain role | Can |
|---|---|---|
| ENS admin key | `OWNER` | sign approvals and cancels of held requests; configure the account |
| Warden agent key | `FLEET_AGENT` (runtime role) | sign routine `setText` edits; *request* a `setAddress` (payee) change |
| Warden broadcaster key | `BROADCASTER` | submit the signed meta-transactions (pays gas) |
| Warden recovery key | `RECOVERY` | stored, unused |

On the ENS side, the resolver grants the Warden account `setText` on `description` and `agent-endpoint[web]`, and
`setAddress` on the Hedera payee record (coin type 2147483944). It holds **no** role on `agent-fleet`, the fleet list.

## The rules, and who enforces each

| Attempt | Outcome | Enforced by |
|---|---|---|
| Agent edits a routine record | **allowed**, at once | Bloxchain: `setText` on the resolver is whitelisted, agent signs request-and-approve, broadcaster submits; ENS role on that key |
| Agent changes a payee address | **held** | Bloxchain: the agent holds only `EXECUTE_TIME_DELAY_REQUEST` on `setAddress`; the owner's signature approves or cancels (24 h time lock on the direct path) |
| Agent changes a payee without review | **rejected** on-chain | Bloxchain: `setAddress` was registered with no request-and-approve action, so no role can hold it (`NoPermission`) |
| Agent rewrites the fleet list | **rejected** on-chain | ENS: the account runs it, the resolver reverts `EACUnauthorizedAccountRoles`, the record ends `FAILED` |
| Any other contract or function | **rejected** on-chain | Bloxchain: target not whitelisted for that selector |

## Live on Sepolia (2026-12-05)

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

Cost: about 0.000046 Sepolia ETH of gas for all of the above (Sepolia gas was ~0.0006 gwei), plus 0.015 ETH moved
from the ENS admin key to the broadcaster and agent keys to pay their gas.

## Run it

```bash
npm run warden:setup -w @autark/api            # mint + configure; safe to rerun, sends only what is missing
npm run warden:demo -w @autark/api             # allowed, ens, bloxchain, approve, held (or name one step)
npm run warden:demo -w @autark/api -- cancel 7 # cancel a held request from the command line
```

`warden:setup` generates `WARDEN_BROADCASTER_KEY`, `WARDEN_AGENT_KEY` and `WARDEN_RECOVERY_KEY` into `apps/api/.env`
(never printed) and writes `WARDEN_ACCOUNT`. The API reads the account on each `/governance` load (cached 15 s).

## Video (2–4 min)

1. `/governance` → Warden section: the account on Etherscan, the five rules.
2. `npm run warden:demo -w @autark/api -- allowed`: the description changes on ENS; the log shows **allowed**.
3. `-- ens` and `-- bloxchain`: two refusals, one by ENS (record FAILED), one by Bloxchain (reverted tx).
4. `-- held`: the payee change appears under **Held on-chain**; press **Cancel**; the record ends CANCELLED on-chain.

## What is not done

- The ENS admin key still holds root roles on the resolver, so it can write without the Warden. The production step is
  to move those roles to the Warden (or a second governed account) and drop them from the key; the status watcher and
  the spawn / prune executors would then write through it too.
- The fleet's spawn / prune proposals (`docs/GOVERNANCE.md`) are approved in our own queue, not through Bloxchain.
- Root [`FEEDBACK.md`](../FEEDBACK.md) is written; the [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7)
  is for the team to submit.
