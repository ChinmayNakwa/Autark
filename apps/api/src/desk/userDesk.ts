import { createHash } from "node:crypto";
import { PrivateKey } from "@hiero-ledger/sdk";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { AgentWalletError, agentAccountId, agentSigningKey, createAgentAccount, ensureAgentWallet, usdcBalance, withWalletLock } from "../agents/wallet.js";
import { currentUser } from "../auth/routes.js";
import { ASSET_SYMBOL, EXPLORER_TX, config, fromUnits, toUnits } from "../config.js";
import { db } from "../db.js";
import { createFleetAccount, type FleetAccount, getFleetAccount } from "../fleet/accounts.js";
import { childPath, deskNameOf } from "../fleet/childDesk.js";
import { transferFrom } from "../hedera/operator.js";
import { verifyService } from "../registry/probe.js";
import { getService, upsertService } from "../registry/store.js";
import { briefInput, briefOutput } from "../sellers/brief.js";
import { ASSET, NETWORK } from "../config.js";
import { deskBooks } from "./books.js";
import { deskPrice } from "./solvency.js";
import { publishStatus } from "./hcs.js";
import { QuotaError, returnQuota, takeQuota } from "../platform/quota.js";

/**
 * A signed-in user's own Export Desk: the same desk code as Autark's, paid into its own Hedera account (created by the
 * operator, key stored encrypted), with its own price, pause and insolvency state, its own books, and a listing owned by
 * the user. Its books publish under `desk.<handle>.<ENS parent>`. The user funds it from their agent wallet.
 */

export class UserDeskError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502 | 503 = 400,
  ) {
    super(message);
  }
}

/** One desk per user, so the id is a stable hash of the address. */
export const userDeskId = (user: string) => `udesk-${createHash("sha256").update(user.toLowerCase()).digest("hex").slice(0, 10)}`;

const handleOf = (user: string): string => {
  const r = db.prepare("SELECT slug FROM firm_profiles WHERE user_address = ?").get(user.toLowerCase()) as { slug: string } | undefined;
  return r?.slug ?? user.toLowerCase().replace(/[^a-z0-9]/g, "").slice(-8);
};

export const getUserDesk = (user: string): FleetAccount | null => {
  const a = getFleetAccount(userDeskId(user));
  return a?.kind === "user" && a.owner === user.toLowerCase() ? a : null;
};

/** Creates the desk's account and listing (once). Needs the operator and SECRETS_KEY, like any agent wallet. */
export async function createUserDesk(user: string, deps: { create?: (key: PrivateKey) => Promise<string>; verify?: boolean } = {}): Promise<FleetAccount> {
  const me = user.toLowerCase();
  const serviceId = userDeskId(me);
  let account: FleetAccount;
  // A new desk account is paid by the operator: bounded per day across all users.
  const fresh = !getUserDesk(me) && !deps.create;
  if (fresh) {
    try {
      takeQuota("desk_account", me);
    } catch (err) {
      if (err instanceof QuotaError) throw new UserDeskError(err.message, 503);
      throw err;
    }
  }
  try {
    account = await createFleetAccount({ serviceId, label: `desk.${handleOf(me)}`, kind: "user", owner: me, parent: null }, { create: deps.create });
  } catch (err: any) {
    if (fresh) returnQuota("desk_account", me);
    throw new UserDeskError(`could not create your desk's account: ${String(err?.message ?? err).slice(0, 160)}`, 503);
  }
  const name = deskNameOf(account);
  const service = upsertService({
    id: serviceId,
    name: `Export Desk (${handleOf(me)})`,
    category: "inference",
    endpoint: `${config.publicBaseUrl}${childPath(serviceId)}`,
    method: "POST",
    price: deskPrice(name).toString(),
    network: NETWORK,
    asset: ASSET,
    payTo: account.accountId,
    inputSchema: briefInput,
    outputSchema: briefOutput,
    description: "A travel quote-pack desk: hires FX, city and Hindi-summary sellers and resells the brief at a margin. Run by its owner's firm on Autark.".slice(0, 500),
    owner: me,
  });
  if (deps.verify !== false) await verifyService(service, { timeoutMs: 20_000 }).catch(() => {});
  return account;
}

/** The user's desk books, or null before they have one. */
export async function userDeskBooks(user: string) {
  const a = getUserDesk(user);
  if (!a) return null;
  return deskBooks({ agent: deskNameOf(a), serviceId: a.serviceId, accountId: a.accountId });
}

/** The most one funding moves: the desk's float is a testnet working balance, not a savings account. */
export const MAX_FUND_UNITS = () => toUnits(20);

/** Moves HBAR from the user's agent wallet to their desk, signed with the agent key; the user's wallet lock is held. */
export async function fundUserDesk(user: string, amount: bigint, deps: { transfer?: typeof transferFrom; balance?: (a: string) => Promise<bigint> } = {}) {
  const desk = getUserDesk(user);
  if (!desk) throw new UserDeskError("you have no desk yet", 404);
  if (amount <= 0n || amount > MAX_FUND_UNITS()) throw new UserDeskError(`fund between 0 and ${fromUnits(MAX_FUND_UNITS())} ${ASSET_SYMBOL} at a time`);
  return withWalletLock(user, async () => {
    const from = agentAccountId(user);
    if (!from) throw new UserDeskError("your agent wallet has no Hedera account yet", 409);
    const held = await (deps.balance ?? usdcBalance)(from);
    if (held < amount) throw new UserDeskError(`your agent wallet holds ${fromUnits(held)} ${ASSET_SYMBOL}, less than ${fromUnits(amount)}`, 409);
    const key = PrivateKey.fromStringECDSA(agentSigningKey(user).replace(/^0x/, ""));
    const out = await (deps.transfer ?? transferFrom)({ from, key, to: desk.accountId, amount });
    if (out.outcome !== "settled") throw new UserDeskError(`the transfer ${out.outcome}: ${out.reason.slice(0, 160)}`, 502);
    await publishStatus({ agent: deskNameOf(desk), status: "active", runwayHours: 0, balanceUnits: (await (deps.balance ?? usdcBalance)(desk.accountId).catch(() => 0n)).toString() }).catch(() => {});
    return { tx: out.transactionId, url: EXPLORER_TX ? EXPLORER_TX + out.transactionId : null };
  });
}

// ---- routes: /registry/mine/desk ------------------------------------------------------------------------------------

export const userDeskRoutes = new Hono();

async function mine(c: Context, run: (me: string) => Promise<unknown>) {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    return c.json((await run(me)) as object);
  } catch (err) {
    if (err instanceof UserDeskError || err instanceof AgentWalletError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
}

const view = async (me: string) => {
  const books = await userDeskBooks(me);
  const a = getUserDesk(me);
  return { hasDesk: Boolean(a), name: a ? deskNameOf(a) : null, listing: a ? getService(a.serviceId) : null, books };
};

userDeskRoutes.get("/", (c) => mine(c, view));
userDeskRoutes.post("/", (c) =>
  mine(c, async (me) => {
    ensureAgentWallet(me);
    await createAgentAccount(me);
    await createUserDesk(me);
    return view(me);
  }),
);
userDeskRoutes.post("/fund", (c) =>
  mine(c, async (me) => {
    const body = z.object({ amount: z.number().positive() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new UserDeskError("give an amount above 0");
    return fundUserDesk(me, toUnits(body.data.amount));
  }),
);
