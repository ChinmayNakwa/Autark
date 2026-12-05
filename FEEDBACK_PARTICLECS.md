# ParticleCS / Bloxchain prize coverage + submit notes

Autark · [ChinmayNakwa/AI4LIFE](https://github.com/ChinmayNakwa/AI4LIFE) · prize: **Best Governed Agentic App with Bloxchain Protocol** ($1,750).

Detailed architecture + explorer links: [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md).  
Builder feedback for the form (root file required by the prize): [`FEEDBACK.md`](FEEDBACK.md).

---

## Qualification checklist

| Requirement | Status | Evidence |
|---|---|---|
| Latest public `@bloxchain/contracts` + `@bloxchain/sdk` + **official deployment addresses** | **Met** | `@bloxchain/contracts` **2.0.0**, `@bloxchain/sdk` **2.0.2**; `official-deployed-addresses.json` via package |
| Deploy on supported network with ≥1 governed **Account** | **Met (two)** | Sepolia BasicAccounts — Treasury [`0xF68CFa32…9D86`](https://sepolia.etherscan.io/address/0xF68CFa32241Fe4582151f842bF97B7D067f29D86) · Fleet ENS [`0x50b6C878…3576`](https://sepolia.etherscan.io/address/0x50b6C87848697056736b38712C84C3fFc1df3576) |
| Public GitHub: setup, architecture, explorer/tx links | **Met** | Repo + `docs/BLOXCHAIN.md` (mint, allow, reject, held txs) |
| Demo video **2–4 min** showing **allowed + rejected** on-chain | **Partial / action needed** | Combined Autark cut (~3:48) includes treasury **Success** allow; ENS Warden has allow + reject + held on-chain. Prefer a **2–4 min chapter** (or short clip) that clearly shows **one allow and one reject** (treasury USDC reject and/or ENS `agent-fleet` FAILED / `NoPermission`) — judges may skim past a long multi-prize reel |
| Root **`FEEDBACK.md`** | **Met** | [`FEEDBACK.md`](FEEDBACK.md) |
| Complete [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7) with repo URL + link to `FEEDBACK.md` | **TODO** | Do before submit |
| Note form completion in submission write-up | **TODO** | One line in ETHGlobal “how it’s made” / prize box |

Extending the Account contract: **not required** — we did not; we used BasicFactory → BasicAccount.

---

## Directions mapping

| Direction | Status | How Autark does it |
|---|---|---|
| **Multi-actor Accounts** | **Met** | OWNER (human/ENS admin) · FLEET_AGENT · BROADCASTER · RECOVERY; treasury owner/broadcaster split |
| **Coordinated Account fleets** | **Met** | Two governed Accounts: treasury WETH rails + fleet ENS record rails |
| **Review-before-settle** | **Met** | Routine `setText` runs at once; payee `setAddress` **held** → owner Approve/Cancel on `/governance` |
| **Composable stacks** | **Met** | Bloxchain + ENSv2 EAC + Hedera payment/identity story (desk still off Bloxchain keys) |

Not a single bot with one bypassable off-chain check: refusals are **on-chain** (`NoPermission`, whitelist, ENS `EACUnauthorizedAccountRoles` inside FAILED records).

---

## Proof txs (point judges here)

### Treasury Warden (allow + reject)

| | |
|---|---|
| Account | https://sepolia.etherscan.io/address/0xF68CFa32241Fe4582151f842bF97B7D067f29D86 |
| Allowed WETH | https://sepolia.etherscan.io/tx/0xecd38604b4a906d02f050dc38a75c33dffb1e95e8cb4c27661ab8208befb1b5b |
| Demo | `npm run blox:demo` — refuse → whitelist → allow WETH → reject USDC |

### Fleet ENS Warden (allow + hold + reject)

| | |
|---|---|
| Account | https://sepolia.etherscan.io/address/0x50b6C87848697056736b38712C84C3fFc1df3576 |
| Allowed text edit | https://sepolia.etherscan.io/tx/0x2059c93c7d66fa6a9037eeb972c7cc207d9e799a57f6fb201a6a779b7b606133 |
| Rejected by ENS (`agent-fleet`) | https://sepolia.etherscan.io/tx/0xce3074ff61d2d29459f3484ec7dce60a63262ee8dbed858cf58b014c9ae5620d |
| Rejected by Bloxchain (payee sans review) | https://sepolia.etherscan.io/tx/0x9f20fdb6c39ba36c10a711b1bf0699b5c0ef22875f27c01d053ed35d0d533b86 |
| Held → approved / cancelled | See table in [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md) |
| UI | `/governance` → Warden section |
| CLI | `npm run blox:ens:setup` · `npm run blox:ens:demo -- allowed\|ens\|bloxchain\|held\|cancel <id>` |

---

## Honest summary

| | |
|---|---|
| Ready for ParticleCS? | **Yes on product + chain** |
| Before submit | (1) Form + note it · (2) Ensure video chapter is **2–4 min** with **allow + reject** obvious · (3) Confirm `FEEDBACK.md` is on `main` |
| Local machine note | New `WARDEN_*` keys after pull need Chinmay’s original broadcaster/agent keys (or owner-submitted role grants) before Cancel/demo CLI works locally — chain proofs above already exist |

---

## Form paste (repo + feedback file)

```text
Repo: https://github.com/ChinmayNakwa/AI4LIFE
FEEDBACK.md: https://github.com/ChinmayNakwa/AI4LIFE/blob/main/FEEDBACK.md
```

After submitting https://forms.gle/DKkTisEkeEeh7nay7, add to the ETHGlobal write-up:

```text
Bloxchain Builder Feedback Form completed; notes in FEEDBACK.md at repo root.
```

---

## Sponsor feedback

Already written for ParticleCS in root [`FEEDBACK.md`](FEEDBACK.md) (mint eth_call gas caps, meta-tx gas estimation, read-after-write RPC lag, `flowReadiness`, policy-by-omission). Use that file for the form; this doc is the prize checklist only.
