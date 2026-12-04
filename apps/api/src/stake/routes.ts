import { Hono } from "hono";
import { claimSummary, listClaims, slashedTotal } from "./claims.js";
import { listStakeEvents, stakeInfo, stakeOf, stakeEnabled } from "./index.js";
import { listServices } from "../registry/store.js";

/** Parked stake surface: always reports disabled so the Sell/Marketplace UI can load without the EVM contract. */
export const stakeRoutes = new Hono();

stakeRoutes.get("/", async (c) => {
  const info = await stakeInfo();
  if (!stakeEnabled()) return c.json({ ...info, claims: claimSummary(), sellers: [] });
  const payTos = [...new Set(listServices().map((s) => s.payTo.toLowerCase()))];
  const sellers = await Promise.all(
    payTos.map(async (payTo) => {
      const slashed = slashedTotal(payTo);
      return { payTo, ...(await stakeOf(payTo)), slashedCount: slashed.count, slashed: slashed.amount.toString() };
    }),
  );
  return c.json({ ...info, claims: claimSummary(), sellers });
});

stakeRoutes.get("/events", (c) => c.json({ events: listStakeEvents({ seller: c.req.query("seller") }) }));
stakeRoutes.get("/claims", (c) => c.json({ claims: listClaims({ state: c.req.query("state"), seller: c.req.query("seller") }) }));
stakeRoutes.all("/*", (c) => c.json({ error: "staking is parked on Hedera" }, 503));
