import { Hono, type Context } from "hono";
import { z } from "zod";
import { currentUser } from "../auth/routes.js";
import { db } from "../db.js";
import { listingsOf, firmListings } from "./firm.js";
import { listBuiltIn } from "../registry/store.js";
import { DAY_MS } from "../x402/userCap.js";
import { claimName, ensState, EnsNameError, refreshRecords } from "./ensName.js";

/**
 * A firm's public page. It is off until its owner turns it on, and shows only what a buyer needs to decide whom to
 * trust: the agents on offer, their checks, and the sales record. Never the wallet, balance, limits, savings or
 * history. Autark's own firm is one of these pages too, built from the built-in listings.
 */

db.exec(`
CREATE TABLE IF NOT EXISTS firm_profiles (
  user_address TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
`);

export const AUTARK_SLUG = "autark";
// Fleet labels are Autark's own ENS names (desk.autark.eth, ...): a firm handle becomes <handle>.autark.eth, so they stay out.
const RESERVED = new Set([AUTARK_SLUG, "admin", "api", "autark-team", "support", "official", "desk", "cfo", "fx", "city", "hindi", "brief", "sentiment", "scraper"]);
const isReserved = (slug: string) => RESERVED.has(slug) || /^desk-\d+$/.test(slug);
export const SLUG = /^[a-z0-9][a-z0-9-]{1,22}[a-z0-9]$/;
export const WINDOW_DAYS = 30;

export interface Profile {
  slug: string;
  name: string;
  isPublic: boolean;
}

const row = (user: string) =>
  db.prepare("SELECT slug, display_name, is_public FROM firm_profiles WHERE user_address = ?").get(user.toLowerCase()) as { slug: string; display_name: string; is_public: number } | undefined;

export function getProfile(user: string): Profile | null {
  const r = row(user);
  return r ? { slug: r.slug, name: r.display_name, isPublic: Boolean(r.is_public) } : null;
}

export class ProfileError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
  }
}

const input = z.object({ slug: z.string().trim().toLowerCase(), name: z.string().trim().min(1).max(40), isPublic: z.boolean() });

export function saveProfile(user: string, raw: unknown): Profile {
  const p = input.safeParse(raw);
  if (!p.success) throw new ProfileError("give a name (up to 40 characters), a handle and whether the page is public");
  const { slug, name, isPublic } = p.data;
  if (!SLUG.test(slug)) throw new ProfileError("the handle is 3 to 24 letters, numbers or dashes, and cannot start or end with a dash");
  if (isReserved(slug)) throw new ProfileError("that handle is reserved", 409);
  const taken = db.prepare("SELECT user_address FROM firm_profiles WHERE slug = ?").get(slug) as { user_address: string } | undefined;
  if (taken && taken.user_address !== user.toLowerCase()) throw new ProfileError("that handle is taken", 409);
  db.prepare(
    `INSERT INTO firm_profiles (user_address, slug, display_name, is_public, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_address) DO UPDATE SET slug = excluded.slug, display_name = excluded.display_name, is_public = excluded.is_public`,
  ).run(user.toLowerCase(), slug, name, isPublic ? 1 : 0, new Date().toISOString());
  return { slug, name, isPublic };
}

/** What anyone may see. Paused listings are left out: buyers cannot use them. */
function publicView(slug: string, name: string, since: string, listings: ReturnType<typeof firmListings>) {
  const live = listings.filter((l) => !l.paused);
  return {
    slug,
    name,
    since,
    windowDays: WINDOW_DAYS,
    totals: { agents: live.length, sales: live.reduce((n, l) => n + l.sales, 0), earned: live.reduce((n, l) => n + l.earned, 0n).toString() },
    agents: live.map((l) => ({ id: l.id, name: l.name, kind: l.kind, price: l.price.toString(), verification: l.verification, sales: l.sales })),
  };
}

export function publicFirm(slug: string, now = Date.now()) {
  const sinceIso = new Date(now - WINDOW_DAYS * DAY_MS).toISOString();
  if (slug === AUTARK_SLUG) {
    const services = listBuiltIn();
    return publicView(AUTARK_SLUG, "Autark", "2026-12-01T00:00:00.000Z", listingsOf(services, [""], {}, sinceIso));
  }
  const r = db.prepare("SELECT user_address, display_name, created_at FROM firm_profiles WHERE slug = ? AND is_public = 1").get(slug) as { user_address: string; display_name: string; created_at: string } | undefined;
  if (!r) return null;
  return publicView(slug, r.display_name, r.created_at, firmListings(r.user_address, sinceIso));
}

export function publicFirms() {
  const rows = db.prepare("SELECT slug FROM firm_profiles WHERE is_public = 1 ORDER BY created_at DESC LIMIT 100").all() as { slug: string }[];
  return [AUTARK_SLUG, ...rows.map((r) => r.slug)].map((s) => publicFirm(s)).filter((f): f is NonNullable<typeof f> => f !== null);
}

const handle = (c: Context, run: (me: string) => unknown) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    return c.json(run(me) as object);
  } catch (err) {
    if (err instanceof ProfileError) return c.json({ error: err.message }, err.status);
    throw err;
  }
};

/** The signed-in user's own settings, mounted at /registry/mine/profile. */
export const profileRoutes = new Hono();
profileRoutes.get("/", (c) => handle(c, (me) => ({ profile: getProfile(me) })));
profileRoutes.put("/", async (c) => {
  const body = await c.req.json().catch(() => null);
  return handle(c, (me) => ({ profile: saveProfile(me, body) }));
});

/** Public, no sign-in, mounted at /registry/firms. */
export const firmsRoutes = new Hono();
firmsRoutes.get("/", (c) => c.json({ firms: publicFirms() }));
firmsRoutes.get("/:slug", (c) => {
  const f = publicFirm(c.req.param("slug").toLowerCase());
  return f ? c.json(f) : c.json({ error: "no such firm, or it is not public" }, 404);
});

/** The firm's ENS name (phase 1 of per-user fleets), mounted at /registry/mine/ens. */
export const ensNameRoutes = new Hono();
const ensHandle = async (c: Context, run: (me: string) => unknown) => {
  const me = currentUser(c);
  if (!me) return c.json({ error: "sign in with your wallet first" }, 401);
  try {
    return c.json((await run(me)) as object);
  } catch (err) {
    if (err instanceof EnsNameError) return c.json({ error: err.message }, err.status);
    if (err instanceof Error && "hash" in err) return c.json({ error: `the platform's ENS write failed: ${err.message}` }, 502);
    throw err;
  }
};
ensNameRoutes.get("/", (c) => ensHandle(c, (me) => ensState(me)));
ensNameRoutes.post("/claim", (c) => ensHandle(c, (me) => claimName(me)));
ensNameRoutes.post("/refresh", (c) => ensHandle(c, (me) => refreshRecords(me)));
