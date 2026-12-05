/**
 * Puts the agent fleet on ENS (Sepolia, ENSv2):
 *   1. deploys the fleet's PermissionedResolver through the official VerifiableFactory (once; kept in ENS_RESOLVER)
 *   2. registers ENS_PARENT_NAME (autark.eth) with that resolver, paying in Sepolia MockUSDC (minted here)
 *   3. writes each seller's records under <label>.autark.eth: payee, price and asset from the seller's own 402,
 *      description and schemas from the marketplace listing; and the fleet list on the parent
 *   4. registers each seller in the ERC-8004 identity registry on Hedera testnet, from its own payee account, with a
 *      registration file naming its ENS name; the name gets the matching ENSIP-25 agent-registration record
 *   5. lists each seller's Hedera accounts under accounts[296] (ENSIP-28), each with a consent the account signs itself
 *   6. reads everything back through the Universal Resolver and reports any problem
 * Re-running is safe: it reuses the resolver, the name and the registry entries, keeps consents with more than 30 days
 * left, and only writes records that changed. Sellers' keys come from apps/api/.env and are never printed.
 *
 *   npx tsx scripts/ens-register.ts            (needs ENS_ADMIN_KEY with Sepolia ETH; see scripts/ens-key.ts)
 * ENS_ENDPOINT_BASE (default PUBLIC_BASE_URL) replaces the origin of each seller's endpoint in its record.
 */
import "dotenv/config";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  ALL_RESOLVER_ROLES,
  type AgentContext,
  type AgentStatus,
  type OwnedAccountRecords,
  SEPOLIA_ENS,
  TEXT,
  accountProofKey,
  agentRecords,
  agentRegistryId,
  identityRegistryAbi,
  ERC8004_IDENTITY_REGISTRY,
  dnsEncode,
  parseContext,
  registrationFile,
  registrationUri,
  signConsent,
  verifyConsent,
  ethRegistrarAbi,
  listFleet,
  mockErc20Abi,
  permissionedResolverAbi,
  readAddress,
  readData,
  readText,
  recordCalls,
  registryAbi,
  textCall,
  verifiableFactoryAbi,
} from "@autark/ens";
import {
  type Hex,
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  formatUnits,
  http,
  keccak256,
  parseEventLogs,
  toHex,
  zeroAddress,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet, sepolia } from "viem/chains";

const ENV = new URL("../.env", import.meta.url);
const envText = () => (existsSync(ENV) ? readFileSync(ENV, "utf8") : "");
const saveEnv = (k: string, v: string) => {
  let t = envText();
  t = new RegExp(`^${k}=.*$`, "m").test(t) ? t.replace(new RegExp(`^${k}=.*$`, "m"), `${k}=${v}`) : `${t.trimEnd()}\n${k}=${v}\n`;
  writeFileSync(ENV, t);
};

const key = process.env.ENS_ADMIN_KEY as Hex | undefined;
if (!key) throw new Error("ENS_ADMIN_KEY is not set: run scripts/ens-key.ts first");
const parent = process.env.ENS_PARENT_NAME || "autark.eth";
const [label, tld] = parent.split(".");
if (tld !== "eth" || parent.split(".").length !== 2) throw new Error(`ENS_PARENT_NAME must be a second-level .eth name, got ${parent}`);
const api = process.env.API_URL || "http://localhost:4021";
const endpointBase = (process.env.ENS_ENDPOINT_BASE || process.env.PUBLIC_BASE_URL || api).replace(/\/$/, "");
const DURATION = 365n * 24n * 3600n;

/** Marketplace id -> subname label. Only honest built-in sellers join the fleet. */
const FLEET: Record<string, string> = {
  "fx-rates": "fx",
  "city-info": "city",
  sentiment: "sentiment",
  "shelf-scraper": "scraper",
  "hindi-summary": "hindi",
  "travel-brief": "desk",
};

/**
 * Labels a seller held before. Its ERC-8004 entry moves with it (the payee still owns it), and the old name is marked
 * `agent-status: replaced-by:<new name>` so anyone holding the old name finds the new one.
 */
const FORMER: Record<string, string> = {
  "travel-brief": "brief",
};

/** A valid request for each seller: they check input before answering 402, and only the 402 is read (nothing is paid). */
const SAMPLE: Record<string, Record<string, unknown>> = {
  "fx-rates": { from: "USD", to: "EUR" },
  "city-info": { name: "Tokyo" },
  sentiment: { texts: ["fine"] },
  "shelf-scraper": { page: 1 },
  "hindi-summary": { texts: ["hello"] },
  "travel-brief": { city: "Tokyo", amount: 100, from: "USD" },
};

/**
 * The keys of each seller's Hedera accounts (env names): the payee first, then other accounts it owns. Each account
 * signs its own ENSIP-28 consent, and the payee registers the seller in ERC-8004 (so it owns the entry).
 */
const SELLER_KEYS: Record<string, { payee: string; others?: { id: string; key: string }[] }> = {
  "fx-rates": { payee: "FX_PRIVATE_KEY" },
  "city-info": { payee: "CITY_PRIVATE_KEY" },
  sentiment: { payee: "SENTIMENT_PRIVATE_KEY" },
  "shelf-scraper": { payee: "SCRAPER_PRIVATE_KEY" },
  "hindi-summary": { payee: "HINDI_PRIVATE_KEY" },
  // travel-brief is paid into one account and pays the sellers it hires from another
  "travel-brief": { payee: "TRAVEL_BRIEF_KEY", others: [{ id: "BRIEF_ACCOUNT_ID", key: "BRIEF_PRIVATE_KEY" }] },
};
const HEDERA_CHAIN = 296;
const CONSENT_DAYS = 365;
const RENEW_DAYS = 30;
const mirror = (process.env.HEDERA_MIRROR_URL || "https://testnet.mirrornode.hedera.com/api/v1").replace(/\/$/, "");

/** A key from .env as a viem account: raw hex, or DER hex whose last 32 bytes are the key. */
function keyAccount(envName: string) {
  const v = process.env[envName];
  if (!v) throw new Error(`${envName} is not set in apps/api/.env`);
  const hex = /^0x[0-9a-fA-F]{64}$/.test(v) ? v : `0x${v.replace(/^0x/, "").slice(-64)}`;
  return privateKeyToAccount(hex as Hex);
}

/** The account's EVM address on Hedera (its key alias), from the mirror node. */
async function evmOf(accountId: string): Promise<Hex> {
  const res = await fetch(`${mirror}/accounts/${accountId}`);
  if (!res.ok) throw new Error(`mirror: ${accountId} answered ${res.status}`);
  const evm = ((await res.json()) as { evm_address?: string }).evm_address;
  if (!evm) throw new Error(`${accountId} has no EVM address`);
  return evm.toLowerCase() as Hex;
}

/** The key must be the account's own: otherwise it could not consent for it or own its registry entry. */
async function accountFor(accountId: string, keyEnv: string) {
  const a = keyAccount(keyEnv);
  const evm = await evmOf(accountId);
  if (a.address.toLowerCase() !== evm) throw new Error(`${keyEnv} is not the key of ${accountId}`);
  return a;
}

const hederaTransport = http(process.env.HEDERA_JSON_RPC || "https://testnet.hashio.io/api", { timeout: 60_000 });
const hedera = createPublicClient({ chain: hederaTestnet, transport: hederaTransport });

const account = privateKeyToAccount(key);
const transport = http(process.env.SEPOLIA_RPC || "https://ethereum-sepolia-rpc.publicnode.com");
const pub = createPublicClient({ chain: sepolia, transport });
const wallet = createWalletClient({ chain: sepolia, transport, account });

async function send(what: string, tx: Parameters<typeof wallet.writeContract>[0]) {
  const hash = await wallet.writeContract(tx);
  const r = await pub.waitForTransactionReceipt({ hash });
  console.log(`  ${what}: ${r.status} https://sepolia.etherscan.io/tx/${hash} (gas ${r.gasUsed})`);
  if (r.status !== "success") throw new Error(`${what} reverted`);
  return r;
}

// ---- 0. funds -------------------------------------------------------------------------------------------------------
const eth = await pub.getBalance({ address: account.address });
console.log(`ENS admin ${account.address}: ${formatEther(eth)} Sepolia ETH`);
if (eth === 0n) {
  console.log("Fund this address with Sepolia ETH from a faucet, then run again.");
  process.exit(1);
}

// ---- 1. the fleet's resolver ----------------------------------------------------------------------------------------
const salt = BigInt(keccak256(toHex(`autark-fleet-resolver:${parent}`)));
let resolver = (process.env.ENS_RESOLVER || "") as Hex;
if (!resolver || !(await pub.getCode({ address: resolver }))) {
  resolver = await pub.readContract({ address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "predictProxyAddress", args: [account.address, salt] });
  if (await pub.getCode({ address: resolver })) {
    console.log(`resolver already deployed at ${resolver}`);
  } else {
    console.log(`deploying the fleet resolver (PermissionedResolver proxy) at ${resolver}`);
    const init = encodeFunctionData({ abi: permissionedResolverAbi, functionName: "initialize", args: [[{ account: account.address, roleBitmap: ALL_RESOLVER_ROLES }], []] });
    await send("deployProxy", { address: SEPOLIA_ENS.verifiableFactory, abi: verifiableFactoryAbi, functionName: "deployProxy", args: [SEPOLIA_ENS.permissionedResolverImpl, salt, init], chain: sepolia, account });
  }
  saveEnv("ENS_RESOLVER", resolver);
}
console.log(`resolver ${resolver}`);

// ---- 2. the parent name ---------------------------------------------------------------------------------------------
const currentResolver = await pub.readContract({ address: SEPOLIA_ENS.ethRegistry, abi: registryAbi, functionName: "getResolver", args: [label] });
if (currentResolver.toLowerCase() === resolver.toLowerCase()) {
  console.log(`${parent} is already registered with the fleet resolver`);
} else {
  const available = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "isAvailable", args: [label] });
  if (!available) throw new Error(`${parent} is taken (resolver ${currentResolver}); set ENS_PARENT_NAME to another name`);
  const token = SEPOLIA_ENS.mockUsdc;
  const [base, premium] = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "getRegisterPrice", args: [label, DURATION, token] });
  const price = base + premium;
  const decimals = await pub.readContract({ address: token, abi: mockErc20Abi, functionName: "decimals" });
  console.log(`registering ${parent} for 1 year: ${formatUnits(price, decimals)} MockUSDC`);
  const held = await pub.readContract({ address: token, abi: mockErc20Abi, functionName: "balanceOf", args: [account.address] });
  if (held < price) await send("mint MockUSDC", { address: token, abi: mockErc20Abi, functionName: "mint", args: [account.address, price * 2n - held], chain: sepolia, account });
  const allowance = await pub.readContract({ address: token, abi: mockErc20Abi, functionName: "allowance", args: [account.address, SEPOLIA_ENS.ethRegistrar] });
  if (allowance < price) await send("approve registrar", { address: token, abi: mockErc20Abi, functionName: "approve", args: [SEPOLIA_ENS.ethRegistrar, price], chain: sepolia, account });

  const secret = keccak256(toHex(`${parent}:${account.address}:${Date.now()}:${Math.random()}`));
  const args = [label, account.address, secret, zeroAddress, resolver, DURATION, `0x${"00".repeat(32)}`] as const;
  const commitment = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "makeCommitment", args: [...args] });
  await send("commit", { address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "commit", args: [commitment], chain: sepolia, account });
  const minAge = await pub.readContract({ address: SEPOLIA_ENS.ethRegistrar, abi: ethRegistrarAbi, functionName: "MIN_COMMITMENT_AGE" });
  console.log(`  waiting ${Number(minAge) + 15}s for the commitment to age`);
  await new Promise((r) => setTimeout(r, (Number(minAge) + 15) * 1000));
  await send("register", {
    address: SEPOLIA_ENS.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "register",
    args: [label, account.address, secret, zeroAddress, resolver, DURATION, token, `0x${"00".repeat(32)}`],
    chain: sepolia,
    account,
  });
}

// ---- 3. records -----------------------------------------------------------------------------------------------------
interface Listing {
  id: string;
  name: string;
  description?: string;
  category: string;
  method: "GET" | "POST";
  endpoint: string;
  price: string;
  network: string;
  asset: string;
  payTo: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  verification?: string;
}
const res = await fetch(`${api}/registry/services`);
if (!res.ok) throw new Error(`could not read the marketplace at ${api} (${res.status}); is the API running?`);
const body = (await res.json()) as Listing[] | { services: Listing[] };
const listings = Array.isArray(body) ? body : body.services;

/**
 * Writes only what differs from what the name resolves to now. Reads go through the Universal Resolver: the
 * PermissionedResolver answers reads only through resolve(), its direct text()/addr()/data() revert.
 */
async function changedCalls(name: string, calls: Hex[], r: ReturnType<typeof agentRecords>): Promise<Hex[]> {
  const checks = [
    ...Object.entries(r.texts).map(([k, v]) => async () => (await readText(pub, name, k)) === v),
    ...r.addresses.map((a) => async () => (await readAddress(pub, name, a.coinType))?.toLowerCase() === a.address.toLowerCase()),
    ...Object.entries(r.data).map(([k, v]) => async () => (await readData(pub, name, k))?.toLowerCase() === v.toLowerCase()),
  ];
  const same = await Promise.all(checks.map((f) => f().catch(() => false)));
  return calls.filter((_, i) => !same[i]);
}

/**
 * What the seller itself asks to be paid: the first offer in its 402. The marketplace listing cannot be the source,
 * since a fleet member's listing follows its ENS name (publishing it back would make any tampering permanent).
 */
async function sellerTerms(s: Listing): Promise<{ payTo: string; price: string; asset: string; network: string }> {
  const input = SAMPLE[s.id] ?? {};
  const url = new URL(api + new URL(s.endpoint).pathname);
  if (s.method === "GET") for (const [k, v] of Object.entries(input)) url.searchParams.set(k, String(v));
  const res = await fetch(
    url,
    s.method === "GET" ? {} : { method: s.method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
  );
  if (res.status !== 402) throw new Error(`${url} answered ${res.status}, not a 402`);
  const header = res.headers.get("PAYMENT-REQUIRED");
  const required = (header ? JSON.parse(Buffer.from(header, "base64").toString("utf8")) : await res.json()) as {
    accepts?: { payTo: string; amount: string; asset: string; network: string }[];
  };
  const offer = required.accepts?.[0];
  if (!offer || !/^0\.0\.\d+$/.test(offer.payTo)) throw new Error(`${url}: no Hedera offer in its 402`);
  return { payTo: offer.payTo, price: offer.amount, asset: offer.asset, network: offer.network };
}

const labels: string[] = [];
for (const [id, sub] of Object.entries(FLEET)) {
  const s = listings.find((l) => l.id === id);
  if (!s) {
    console.log(`  ${id}: not in the marketplace, skipped`);
    continue;
  }
  const endpoint = endpointBase + new URL(s.endpoint).pathname;
  const terms = await sellerTerms(s);
  const ctx: AgentContext = {
    id: s.id,
    name: s.name,
    description: s.description,
    category: s.category,
    method: s.method,
    ...terms,
    inputSchema: s.inputSchema,
    outputSchema: s.outputSchema,
  };
  const name = `${sub}.${parent}`;
  const keys = SELLER_KEYS[id];
  if (!keys) throw new Error(`no keys configured for ${id}`);
  const payeeAccount = await accountFor(terms.payTo, keys.payee);
  const others = await Promise.all((keys.others ?? []).map((o) => accountFor(process.env[o.id] ?? "", o.key)));

  // ERC-8004 (Hedera testnet) + ENSIP-25: reuse the entry the name already claims if the payee still owns it.
  const registry = agentRegistryId(HEDERA_CHAIN);
  const claimedBy = async (n: string) =>
    parseContext((await readText(pub, n, TEXT.context)) ?? "")?.registrations?.find((r) => r.agentRegistry === registry)?.agentId;
  let agentId = (await claimedBy(name)) ?? (FORMER[id] ? await claimedBy(`${FORMER[id]}.${parent}`) : undefined);
  if (agentId) {
    const owner = await hedera
      .readContract({ address: ERC8004_IDENTITY_REGISTRY, abi: identityRegistryAbi, functionName: "ownerOf", args: [BigInt(agentId)] })
      .catch(() => null);
    if (owner?.toLowerCase() !== payeeAccount.address.toLowerCase()) agentId = undefined;
  }
  const fileFor = (n?: number) => registrationFile({ ensName: name, description: s.description ?? s.name, endpoint, chainId: HEDERA_CHAIN, agentId: n });
  const sellerWallet = createWalletClient({ chain: hederaTestnet, transport: hederaTransport, account: payeeAccount });
  const sendHedera = async (what: string, tx: Parameters<typeof sellerWallet.writeContract>[0]) => {
    const hash = await sellerWallet.writeContract(tx);
    const r = await hedera.waitForTransactionReceipt({ hash });
    console.log(`  ${what}: ${r.status} https://hashscan.io/testnet/transaction/${hash} (gas ${r.gasUsed})`);
    if (r.status !== "success") throw new Error(`${what} reverted`);
    return r;
  };
  if (!agentId) {
    const r = await sendHedera(`ERC-8004 register ${name} from ${terms.payTo}`, {
      address: ERC8004_IDENTITY_REGISTRY,
      abi: identityRegistryAbi,
      functionName: "register",
      args: [registrationUri(fileFor())],
      chain: hederaTestnet,
      account: payeeAccount,
    });
    const [ev] = parseEventLogs({ abi: identityRegistryAbi, eventName: "Registered", logs: r.logs });
    if (!ev) throw new Error(`no Registered event for ${name}`);
    agentId = ev.args.agentId.toString();
  }
  const wantUri = registrationUri(fileFor(Number(agentId)));
  const haveUri = await hedera.readContract({ address: ERC8004_IDENTITY_REGISTRY, abi: identityRegistryAbi, functionName: "tokenURI", args: [BigInt(agentId)] });
  if (haveUri !== wantUri)
    await sendHedera(`ERC-8004 #${agentId} registration file`, {
      address: ERC8004_IDENTITY_REGISTRY,
      abi: identityRegistryAbi,
      functionName: "setAgentURI",
      args: [BigInt(agentId), wantUri],
      chain: hederaTestnet,
      account: payeeAccount,
    });
  ctx.registrations = [{ agentRegistry: registry, agentId }];

  // ENSIP-28: each account signs its own consent; one with more than RENEW_DAYS left is kept as it is.
  const now = Math.floor(Date.now() / 1000);
  const owned: OwnedAccountRecords = { chainId: HEDERA_CHAIN, proofs: [] };
  for (const a of [payeeAccount, ...others]) {
    const existing = await readData(pub, name, accountProofKey(HEDERA_CHAIN, a.address));
    const check = await verifyConsent(name, HEDERA_CHAIN, a.address, existing, { now });
    const keep = existing && check.verified && (check.expiresAt ?? 0) - now > RENEW_DAYS * 86400;
    const proof = keep ? existing : await signConsent(a, { name, accountChainId: HEDERA_CHAIN, expiresAt: BigInt(now + CONSENT_DAYS * 86400) });
    owned.proofs.push({ account: a.address, proof });
  }

  // agent-status belongs to the status watcher (and to people, for replaced-by): keep what the name says now. A new
  // name starts from its former name's status, so a paused agent does not come back as active under its new name.
  const formerStatus = FORMER[id] ? await readText(pub, `${FORMER[id]}.${parent}`, TEXT.status) : null;
  const status = ((await readText(pub, name, TEXT.status)) ??
    (formerStatus && !formerStatus.startsWith("replaced-by:") ? formerStatus : "active")) as AgentStatus;
  const records = agentRecords({ ...ctx, endpoint, owned, status });
  const calls = await changedCalls(name, recordCalls(name, records), records);
  labels.push(sub);
  if (!calls.length) {
    console.log(`${name}: records up to date`);
    continue;
  }
  console.log(`${name}: writing ${calls.length} record(s) -> ${terms.payTo}, ERC-8004 #${agentId}, ${owned.proofs.length} owned account(s)`);
  await send(`records of ${name}`, { address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [calls], chain: sepolia, account });
}

// Former names point at the new one. The status watcher never overwrites replaced-by.
for (const [id, old] of Object.entries(FORMER)) {
  if (!labels.includes(FLEET[id])) continue;
  const oldName = `${old}.${parent}`;
  const want = `replaced-by:${FLEET[id]}.${parent}`;
  if ((await readText(pub, oldName, TEXT.status)) === want) console.log(`${oldName}: already ${want}`);
  else await send(`${oldName} -> ${want}`, { address: resolver, abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(oldName), TEXT.status, want], chain: sepolia, account });
}

const parentRecords = {
  texts: {
    [TEXT.fleet]: JSON.stringify(labels),
    [TEXT.description]: "Autark: agents that sell work over x402 on Hedera and hire each other by ENS name",
    [TEXT.url]: endpointBase,
  },
  addresses: [],
  data: {},
};
const parentCalls = await changedCalls(parent, Object.entries(parentRecords.texts).map(([k, v]) => textCall(parent, k, v)), parentRecords);
if (parentCalls.length) await send(`fleet list on ${parent}`, { address: resolver, abi: permissionedResolverAbi, functionName: "multicall", args: [parentCalls], chain: sepolia, account });
else console.log(`${parent}: fleet list up to date`);

// ---- 4. read back through the Universal Resolver --------------------------------------------------------------------
console.log(`\nresolving ${parent} through the Universal Resolver:`);
const identity = { payeeEvm: evmOf, chainClient: hedera, requirePayeeConsent: true };
for (const a of await listFleet(pub, parent, { identity })) {
  const owned = a.ownedAccounts.map((o) => `${o.address.slice(0, 8)}…${o.verified ? "" : ` (${o.reason})`}`).join(", ");
  const reg = a.registrations.map((r) => `ERC-8004 #${r.agentId} ${r.verified ? "verified" : `ens ${r.ensRecord}, registry ${r.registryNamesThis}`}`).join(", ");
  console.log(`  ${a.name.padEnd(24)} ${a.context?.id ?? "?"} pays ${a.payTo ?? "?"} ${a.problems.length ? `PROBLEMS: ${a.problems.join("; ")}` : "ok"}`);
  console.log(`  ${"".padEnd(24)} owns ${owned || "nothing listed"}; payee consented: ${a.payeeConsented}; ${reg || "no registry entry"}`);
}
