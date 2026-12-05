/**
 * The Warden's allowed / held / rejected demo, every outcome on Sepolia:
 *
 *   allowed   the agent edits desk.autark.eth's description through the account: runs at once
 *   ens       the agent tries to rewrite the fleet list (agent-fleet on autark.eth): the account runs it, the ENS
 *             resolver refuses it (the account holds no role on that key), and the record ends FAILED
 *   bloxchain the agent tries to change fx.autark.eth's payee without review: Bloxchain refuses it (no such action)
 *   approve   the agent requests a payee change that keeps fx's payee as it is; it is held, the owner approves it
 *   held      the agent requests fx's payee be moved to 0x…dEaD; it is held for a person to cancel on /governance
 *
 *   npm run blox:ens:demo -- [allowed|ens|bloxchain|approve|held|all]   (default all)
 *   npm run blox:ens:demo -- cancel <txId>          (cancel a held request)
 */
import { dnsEncode, permissionedResolverAbi, readAddress, readText } from "@autark/ens";
import { type Hex, encodeFunctionData, formatEther, keccak256, toHex } from "viem";
import { config } from "../src/config.js";
import { addressOf, agentSigns, attemptRefused, decide, guardAs, publicClient, requestPayeeChange, textEdit } from "../src/warden/account.js";
import { OP_PAYEE, PAYEE_COIN_TYPE, SET_ADDRESS } from "@autark/governance";

const parent = config.ens.parent || "autark.eth";
const resolver = config.ens.resolver as Hex;
const ATTACKER: Hex = "0x000000000000000000000000000000000000dEaD";
const pub = publicClient();

// Read through the Universal Resolver, as everyone else reads the names.
const text = async (name: string, key: string) => (await readText(pub, name, key)) ?? "";
const payee = (name: string) => readAddress(pub, name, PAYEE_COIN_TYPE);
const line = (s: string) => console.log(`\n== ${s}`);

const steps: Record<string, () => Promise<void>> = {
  async allowed() {
    line("allowed: a routine edit runs at once");
    const name = `desk.${parent}`;
    const now = await text(name, "description");
    const suffix = " · records guarded by a Bloxchain Warden";
    const value = now.endsWith(suffix) ? now : `${now}${suffix}`;
    const r = await textEdit(name, "description", value);
    console.log(`  record #${r.txId} ${r.status}: https://sepolia.etherscan.io/tx/${r.hash}`);
    console.log(`  ${name} description is now: ${await text(name, "description")}`);
  },
  async ens() {
    line("rejected by ENS: the fleet list is not the Warden's to edit");
    const SET_TEXT_ROLE = 1n << 4n;
    const can = await pub.readContract({
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "hasRoles",
      args: [BigInt(keccak256(toHex("agent-fleet"))), SET_TEXT_ROLE, config.warden.account as Hex],
    });
    if (can) throw new Error("the Warden holds a role on agent-fleet: not sending an edit that would go through");
    const before = await text(parent, "agent-fleet");
    const r = await textEdit(parent, "agent-fleet", `${before},attacker`);
    console.log(`  record #${r.txId} ${r.status}${r.innerRevert ? `, inside: ${r.innerRevert}` : ""}: https://sepolia.etherscan.io/tx/${r.hash}`);
    const after = await text(parent, "agent-fleet");
    console.log(`  agent-fleet ${after === before ? "unchanged" : "CHANGED"}: ${after}`);
  },
  async bloxchain() {
    line("rejected by Bloxchain: a payee change may not skip review");
    const name = `fx.${parent}`;
    const calldata = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: [dnsEncode(name), PAYEE_COIN_TYPE, ATTACKER] });
    const signed = await agentSigns(SET_ADDRESS, OP_PAYEE, calldata, 250_000n);
    const r = await attemptRefused(`payee change for ${name} without review`, name, (o) => guardAs("broadcaster").requestAndApproveExecution(signed, o), addressOf("broadcaster"));
    console.log(`  refused: ${r.revert}\n  failed transaction: https://sepolia.etherscan.io/tx/${r.hash}`);
    console.log(`  ${name} payee unchanged: ${await payee(name)}`);
  },
  async approve() {
    line("held, then approved by the owner: a payee change that keeps fx's payee");
    const name = `fx.${parent}`;
    const current = (await payee(name)) as Hex;
    const req = await requestPayeeChange(name, current, PAYEE_COIN_TYPE);
    console.log(`  requested, record #${req.txId} pending: https://sepolia.etherscan.io/tx/${req.hash}`);
    const d = await decide(BigInt(req.txId), "approve", "owner (demo)");
    console.log(`  approved by the owner's signature, record ${d.status}: https://sepolia.etherscan.io/tx/${d.hash}`);
  },
  async held() {
    line("held: a payee change to 0x…dEaD waits for a person");
    const name = `fx.${parent}`;
    const req = await requestPayeeChange(name, ATTACKER, PAYEE_COIN_TYPE);
    console.log(`  requested, record #${req.txId} pending: https://sepolia.etherscan.io/tx/${req.hash}`);
    console.log(`  cancel it on /governance (Warden section), or: npm run blox:ens:demo -- cancel ${req.txId}`);
  },
};

(async () => {
  if (!config.warden.enabled) throw new Error("the Warden is not set up: run npm run blox:ens:setup");
  const [what = "all", arg] = process.argv.slice(2);
  const keys = ["broadcaster", "agent"] as const;
  const before = await Promise.all(keys.map((k) => pub.getBalance({ address: addressOf(k) })));
  if (what === "cancel") {
    const d = await decide(BigInt(arg), "cancel", "owner (demo)");
    console.log(`record #${arg} ${d.status}: https://sepolia.etherscan.io/tx/${d.hash}`);
  } else {
    const run = what === "all" ? Object.keys(steps) : [what];
    for (const s of run) {
      if (!steps[s]) throw new Error(`unknown step ${s}; one of ${Object.keys(steps).join(", ")}, all, cancel <txId>`);
      await steps[s]();
    }
  }
  const after = await Promise.all(keys.map((k) => pub.getBalance({ address: addressOf(k) })));
  console.log(`\ngas: broadcaster ${formatEther(before[0] - after[0])} ETH, agent ${formatEther(before[1] - after[1])} ETH`);
})().catch((err) => {
  console.error("warden demo failed:", err?.shortMessage ?? err?.message ?? err, err?.hash ? `https://sepolia.etherscan.io/tx/${err.hash}` : "");
  process.exit(1);
});
