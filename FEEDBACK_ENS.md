# ENS (ENSv2) prize coverage + builder feedback

Autark · [ChinmayNakwa/Autark](https://github.com/ChinmayNakwa/Autark) · parent namespace **`autark.eth`** on **Sepolia** · fleet resolver `0x3845FF1E969Bf67a2753BD3D6C60A21F59202311`.

Prize: **Best Integration of AI Agents with ENSv2** ($5,000).

---

## Qualification checklist

| Requirement | Status | Evidence |
|---|---|---|
| ENS clearly improves identity / discoverability (not cosmetic) | **Met** | Hire-by-name (`desk.autark.eth`); payment refused if ENS payee/status disagree; marketplace prefers names the fleet resolves |
| Names registered on **Sepolia or Mainnet** and resolve | **Met (Sepolia)** | `*.autark.eth` — desk, fx, city, hindi, scraper, sentiment, cfo, … |
| Bonus: **Mainnet** | **Not done** | Sepolia only |
| Functional demo (no hard-coded values) | **Met** | Records read live from resolver; watcher writes from HCS; hire uses resolved endpoint/payTo |
| **Working live demo URL** (video alone fails) | **Must keep live** | Web app `https://autark-two.vercel.app` (Vercel) in front of the API `https://autark-txyq.onrender.com` (Render); every name's `agent-endpoint[web]` points at the API through `ENS_ENDPOINT_BASE`. `/fleet`, the hire script and the playground must stay reachable at submit time. Video alone does **not** qualify |

### Brief directions (how we map)

| Brief idea | Status | Where |
|---|---|---|
| Fleet as **subtree** of namespace | **Met** | `agent-fleet` on `autark.eth` → `fx.autark.eth`, `desk.autark.eth`, … |
| Spawn / evolutionary **prune** | **Met** | `/governance` spawn `desk-N` + prune insolvent (human approve); docs/`GOVERNANCE.md` |
| **Enhanced Access Control** — delegate edit rights | **Met** | Bloxchain ENS Warden holds scoped resolver roles (`description`, `agent-endpoint[web]`, payee `setAddress`); payee changes held for owner; `agent-fleet` not granted — [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md). Each signed-in user also gets their own Warden guarding their own resolver, so it cannot touch another firm's records (`apps/api/src/warden/userWarden.ts`) |
| Names beyond our own fleet | **Met in code** | A signed-in firm can claim `<handle>.autark.eth`; with `ENS_SUBREGISTRY` set it is a label in a sub-registry with a resolver of its own, so one firm's records cannot be edited through another's role. The platform signs the writes (`apps/api/src/firm/ensName.ts`, `ensChain.ts`). Live on the deployment only if `ENS_SUBREGISTRY` is set there |
| Owner rights from ENS | **Met** | Who may approve, cancel or run the watcher is read from the on-chain owner of `autark.eth` (`apps/api/src/auth/ensOwner.ts`), not a shared admin token box |
| Publish how to reach over **MCP or A2A** | **Partial** | Paid **MCP** tools at `/mcp` (x402); agent reachability primarily `agent-endpoint[web]` + marketplace. Not a full A2A agent card story |
| Link name → **on-chain agent registry** | **Met** | **ENSIP-25** + **ERC-8004** on Hedera; Fleet UI “verified both ways” |
| List operated accounts + **signed consent** | **Met** | **ENSIP-28** owned accounts + payee consent |
| Declare **assets / chains** preferred for pay | **Met** | **ENSIP-31** `payment-preference` (HBAR / hedera:testnet) |

### Supporting ENSIPs we implement

| Spec | Use |
|---|---|
| ENSIP-25 | AI agent registry name verification |
| ENSIP-26 | Agent text records (`agent-status`, endpoint, context, …) |
| ENSIP-28 | Name-owned accounts + consent |
| ENSIP-31 | Payment preferences |
| ENSIP-11 | Hedera coin-type payee address |

Code: `packages/ens/`, `apps/api/src/registry/ens.ts`, `watcher.ts`, `fleet/`, `apps/api/src/warden/`, `apps/api/src/firm/ensName.ts`, `apps/api/src/auth/ensOwner.ts`. UI: `/fleet`, `/governance` (lists only Autark's own fleet; user firms and their owners' addresses stay off the public page).

---

## Live demo — submit checklist

Judges need a **clickable live demo**, not only the video.

1. Deploy the API on Render and the web app on Vercel; set `PUBLIC_BASE_URL` and `ENS_ENDPOINT_BASE` to the Render URL, `API_URL` on Vercel to the same, then run `npm run ens:register -w @autark/api` once with the production env so every name points at it.  
2. Confirm `npm run hire -w @autark/api -- desk.autark.eth '{"city":"Tokyo","amount":100,"from":"GBP"}'` works from a machine that is not localhost-only.  
3. Put in the submission:  
   - Live app URL `https://autark-two.vercel.app` and API URL `https://autark-txyq.onrender.com`  
   - Fleet page URL (`https://autark-two.vercel.app/fleet`)  
   - Example: resolve `desk.autark.eth` + hire  
4. Keep Sepolia RPC + `ENS_ADMIN_KEY` / watcher healthy during judging windows.

**Risk:** the API keeps SQLite on a Render disk, replicated with Litestream (`docs/BACKUP_RESTORE.md`); keep the paid instance running through judging, and check `/readyz`.

---

## Honest summary

| | |
|---|---|
| Ready for ENS prize? | **Yes**, if the **live demo link stays up** |
| Strongest story | Subtree fleet + ENSIP-25/28/31 + HCS→`agent-status` watcher + Warden EAC for record edits + spawn/prune |
| Gaps | Mainnet bonus; A2A less emphasized than MCP/endpoint; live URL ops |

---

## Demo video timestamps (Autark combined cut, **3:48**)

File judges watch: `Autark-Demo-3m50.mp4`. ENS is load-bearing earlier too (hire-by-name), then explicit fleet/governance chapters.

| Time | On screen | ENS prize thread |
|---|---|---|
| **0:30–0:43** | Export Desk as `desk.autark.eth` | Name is the firm identity, not a label |
| **1:11–1:31** | Live hire / settle | Hire path that resolves payTo / endpoint from ENS |
| **2:13–2:33** | Fleet — `*.autark.eth`, ENSIP / ERC-8004 checks | **Primary ENS chapter:** subtree under `autark.eth`, payee consent, registry both ways |
| **2:33–2:53** | Governance — prune / spawn, human Approve | Spawn/prune proposals; person must approve writes |
| **3:25–3:48** | Bloxchain Warden (Sepolia) | Cross-ref: EAC / Warden rails for ENS record edits (ParticleCS prize; see `FEEDBACK_PARTICLECS.md`) |

**Judges:** jump to **2:13** for the clearest ENS identity demo; keep the **live URL** up (video alone fails the brief).

---

## Builder feedback for ENS

### What worked well

- **ENSIPs 25 / 28 / 31 as a hire gate.** Resolving payTo, consent, payment-preference, and ERC-8004 agreement before signing an x402 transfer made ENS load-bearing, not a label on a card.
- **`agent-fleet` subtree + PermissionedResolver.** One parent list, many child labels, per-key roles — matches the “fleet under a namespace” brief almost literally.
- **HCS → `agent-status` watcher.** Agents publish solvency on Hedera; Sepolia text records follow; hire refuses `paused` / `insolvent` unsigned. Cross-chain identity with a clear story.
- **EAC + Bloxchain Warden.** Delegating only routine text keys to an agent account, holding payee `setAddress` for a person, and leaving `agent-fleet` ungated to the agent is exactly the Enhanced Access Control direction.
- **Agent-native mental model.** `agent-endpoint[web]` + context JSON + hire-by-name CLI is how other agents actually discover and pay.

### Where we lost time

1. **Public endpoint + ENS rewrite.** Moving every name’s `agent-endpoint[web]` onto a public URL (`ens:register`) is easy to get wrong once; docs that show “public URL → `ENS_ENDPOINT_BASE` → one multicall register” as the canonical path would help.
2. **Sepolia gas / RPC flakiness** during fleet multicalls and watcher writes — retries and simulate-first helped; a recommended Sepolia RPC for ENS writers would reduce noise.
3. **Mainnet cost / timing.** We stayed on Sepolia for the hackathon; clearer “minimum Mainnet subset for bonus points” (e.g. parent only vs full fleet) would help teams plan.
4. **Live-demo requirement vs video-first culture.** Easy to miss that **video alone fails**. Putting that in bold on the prize card (you already do) and in the workshop is good — keep stressing “URL must resolve during judging.”

### Small asks

- Example **agent-fleet** JSON + child record set (context, endpoint, status, preference, ENSIP-28) as a copy-paste fixture.  
- Note on **coin type for Hedera** next to ENSIP-11 / payment examples (we encode testnet 296).  
- Clarify whether **MCP URL in text records** vs A2A is preferred for “publish what an agent does.”

### Links

- ENSv2 overview: https://docs.ens.domains/ensv2/overview  
- ENSIP-25 / 26 / 28 / 31 as linked on the prize page  
- Our notes: [`docs/ENS_WATCHER.md`](docs/ENS_WATCHER.md), [`docs/GOVERNANCE.md`](docs/GOVERNANCE.md), [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md) (ENS Warden)
