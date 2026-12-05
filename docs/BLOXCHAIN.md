# Bloxchain Warden — not started

ParticleCS **Best Governed Agentic App** ($1,750). Autark’s intended use: governed accounts on **Sepolia** guard ENS record edits (allow / hold / reject), layered with ENS roles that decide *which* name a key may touch. See [`PLAN_OUR_SIDE.md`](./PLAN_OUR_SIDE.md) §3.

## Why this file exists

As of the prize E2E pass, the repo has **no** `@bloxchain/sdk` / `@bloxchain/contracts` integration. Hedera Most Profitable, ENS fleet, and CFO paths are submission-ready without it. This prize remains open.

## Finish checklist

1. Sepolia ETH (minting a BasicAccount is ~77M gas — keep to ≤3 accounts).
2. Install `@bloxchain/sdk` + `@bloxchain/contracts`; use [official addresses](https://github.com/PracticalParticle/Bloxchain-Protocol/blob/main/official-deployed-addresses.json).
3. Mint ≥1 governed Account; whitelist ENS resolver `setText` (routine price/endpoint); require review for payout/`setAddr`.
4. Demo txs: **allowed** edit, **rejected** (`NoPermission`), **held → meta-tx approve** (skip 1-day timelock for the live demo).
5. Root [`FEEDBACK.md`](../FEEDBACK.md) + [Builder Feedback Form](https://forms.gle/DKkTisEkeEeh7nay7); **2–4 min** video of allow + reject.

## Env you will need

```env
# apps/api/.env (suggested names — not wired yet)
BLOXCHAIN_DEPLOYER_KEY=   # Sepolia ECDSA, hex
# ENS_ADMIN_KEY already used for fleet writes; Warden accounts should hold ENS roles instead of the EOA where possible
```

## Resources

- https://docs.bloxchain.app/developers  
- https://github.com/PracticalParticle/Bloxchain-Protocol  
- https://www.npmjs.com/package/@bloxchain/sdk  
