import { type Context, Hono } from "hono";
import { z } from "zod";
import { AgentWalletError } from "../agents/wallet.js";
import { currentUser } from "../auth/routes.js";
import { hasActiveRun } from "../buyer/scout.js";
import { hbar, tinybars } from "../cfo/model.js";
import { hasActiveChain } from "../chains/chains.js";
import { HostedError } from "../hosted/agents.js";
import { CEILING, decide, DcaError, sellAll, view } from "./dca.js";
import { saveSettings } from "./store.js";
import { isTokenSymbol, type TokenSymbol } from "./tokens.js";

/** A signed-in user's own smart DCA, mounted at /registry/mine/dca. */
export const dcaRoutes = new Hono();

async function mine(c: Context, run: (me: string) => Promise<unknown>) {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    return c.json((await run(me)) as object);
  } catch (err) {
    if (err instanceof DcaError || err instanceof HostedError || err instanceof AgentWalletError) return c.json({ error: err.message }, err.status as 400);
    throw err;
  }
}

/** A run or chain paying from the same wallet would race the buy for the balance and the daily limit. */
const idle = (me: string) => {
  if (hasActiveRun(me) || hasActiveChain(me)) throw new DcaError("a run or one of your chains is still paying from your agent wallet; wait for it to finish", 409);
};

/** The token from ?token=; SAUCE when none is named, refused when it is not one we offer. */
function tokenOf(c: Context): TokenSymbol {
  const t = c.req.query("token") ?? "SAUCE";
  if (!isTokenSymbol(t)) throw new DcaError("that token is not offered");
  return t;
}

dcaRoutes.get("/", (c) => mine(c, async (me) => view(me, tokenOf(c))));
dcaRoutes.post("/decide", (c) =>
  mine(c, async (me) => {
    idle(me);
    return decide(me, tokenOf(c));
  }),
);
dcaRoutes.post("/sell", (c) =>
  mine(c, async (me) => {
    idle(me);
    return sellAll(me, tokenOf(c));
  }),
);

const amounts = z.object({ maxBuyHbar: z.number().positive(), sharePct: z.number().int().min(1).max(100) });

dcaRoutes.put("/settings", (c) =>
  mine(c, async (me) => {
    const body = amounts.safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new DcaError("give maxBuyHbar above 0 and sharePct as a whole number from 1 to 100");
    const max = tinybars(body.data.maxBuyHbar);
    if (max < CEILING.minBuy || max > CEILING.maxBuy) throw new DcaError(`one buy must be between ${hbar(CEILING.minBuy)} and ${hbar(CEILING.maxBuy)} HBAR`);
    saveSettings(me, max, body.data.sharePct);
    return { ok: true };
  }),
);
