import { type Context, Hono } from "hono";
import { currentUser } from "../auth/routes.js";
import { decideProposal, ProposalError, setPaused } from "./proposals.js";

/** What a signed-in user decides about their own listings, mounted at /registry/mine/firm. */
export const firmRoutes = new Hono();

function act(c: Context, run: (me: string) => void) {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    run(me);
    return c.json({ ok: true });
  } catch (err) {
    if (err instanceof ProposalError) return c.json({ error: err.message }, err.status);
    throw err; // anything else is a real failure: app.onError logs it and answers 500
  }
}

for (const decision of ["approve", "reject"] as const) {
  firmRoutes.post(`/proposals/:id/${decision}`, (c) => act(c, (me) => decideProposal(me, Number(c.req.param("id")) || 0, decision === "approve")));
}
for (const action of ["pause", "resume"] as const) {
  firmRoutes.post(`/listings/:listing/${action}`, (c) => act(c, (me) => setPaused(me, c.req.param("listing") ?? "", action === "pause")));
}
