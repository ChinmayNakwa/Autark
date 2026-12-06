import type * as Wire from "@autark/wire";
import { describe, expect, it } from "vitest";
import type { deskBooks } from "../src/desk/books.js";
import type { governanceView } from "../src/fleet/routes.js";
import type { publicFirm } from "../src/firm/profile.js";
import type { fleetView } from "../src/registry/ens.js";
import type { watcherView } from "../src/registry/watcher.js";
import type { wardenView } from "../src/warden/view.js";
import type { scheduler } from "../src/x402/scheduler.js";
import type { getRun } from "../src/buyer/scout.js";
import type { view as dcaView, decide as dcaDecide } from "../src/dca/dca.js";
import type { firmFor } from "../src/firm/firm.js";
import type { summariseAttacks } from "../src/registry/attacks.js";
import type { listSales, Category, LedgerStatus, Reputation, ServiceWithReputation, Verification } from "../src/registry/store.js";

/**
 * Compile-time contract between what the API builds and what the web app (via @autark/wire) expects to read. There is
 * nothing to run: if a field is renamed, retyped or a status is added on one side only, `npm run typecheck` fails here,
 * naming the shape that drifted. Extend it when a new shape starts crossing the wire.
 */
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Fits<From, To> = [From] extends [To] ? true : false;
const ok = <T extends true>(): T | undefined => undefined;

// Value sets the UI switches on must match exactly: a status only one side knows is a page that cannot render it.
ok<Same<Category, Wire.Category>>();
ok<Same<LedgerStatus, Wire.LedgerStatus>>();
ok<Same<Reputation, Wire.Reputation>>();
ok<Same<Verification, Wire.Service["verification"]>>();

// What /registry/services returns for a listing must satisfy the wire shape.
ok<Fits<ServiceWithReputation, Wire.Service>>();

// Pages that read a builder's result directly.
ok<Fits<ReturnType<typeof fleetView>, Wire.FleetView>>();
ok<Fits<ReturnType<typeof watcherView>, Wire.EnsWatcherView>>();
ok<Fits<ReturnType<typeof governanceView>, Wire.GovernanceView>>();
ok<Fits<Awaited<ReturnType<typeof deskBooks>>, Wire.DeskBooks>>();
ok<Fits<Awaited<ReturnType<typeof wardenView>>, Wire.WardenView>>();
ok<Fits<NonNullable<ReturnType<typeof publicFirm>>, Wire.PublicFirm>>();
ok<Fits<ReturnType<typeof scheduler.status>, Wire.QueueStatus>>();

// The route adds proposals and activity to what firmFor builds (registry/routes.ts, GET /mine/firm).
ok<Fits<Awaited<ReturnType<typeof firmFor>>, Omit<Wire.FirmView, "proposals" | "activity">>>();
ok<Fits<Awaited<ReturnType<typeof dcaView>>, Wire.DcaView>>();
ok<Fits<Awaited<ReturnType<typeof dcaDecide>>, Wire.DcaDecision>>();
// The route adds notPaidUsdc (display form of notPaidUnits).
ok<Fits<ReturnType<typeof summariseAttacks>, Omit<Wire.AttackSummary, "notPaidUsdc">>>();
// The routes add explorer links and display amounts to stored rows (GET /registry/sales and /registry/ledger).
ok<Fits<ReturnType<typeof listSales>[number], Omit<Wire.Sale, "explorer" | "amount_usdc">>>();
ok<Fits<NonNullable<ReturnType<typeof getRun>>, Wire.Run>>();

describe("wire contract", () => {
  it("is checked by the typechecker (this file fails to compile on drift)", () => {
    expect(true).toBe(true);
  });
});
