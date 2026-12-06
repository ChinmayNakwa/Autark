import { ASSET, ASSET_SYMBOL, EXPLORER_TX, config, fromUnits } from "../config.js";
import { listSales } from "../registry/store.js";
import { BRIEF_ID } from "../sellers/brief.js";
import { getDeskState, deskPrice, runwayHours, DESK_TYPICAL_COGS } from "./solvency.js";
import { DESK_AGENT, hcsExplorerUrl, isDeskName, listDeskEvents } from "./hcs.js";
import { usdcBalance } from "../agents/wallet.js";
import { searchServices } from "../registry/store.js";
import { expectedCogs } from "../sellers/brief.js";

const DESK_ACCOUNT = () => config.payTo.travelBrief || config.travelBriefAccountId;

export interface DeskBooks {
  agent: string;
  serviceId: string;
  accountId: string;
  asset: string;
  assetSymbol: string;
  status: string;
  priceUnits: string;
  priceDisplay: string;
  priceBps: number;
  balanceUnits: string;
  balanceDisplay: string;
  runwayHours: number;
  revenueUnits: string;
  revenueDisplay: string;
  cogsUnits: string;
  cogsDisplay: string;
  marginUnits: string;
  marginDisplay: string;
  marginPct: number;
  jobsSold: number;
  supplierPays: number;
  note: string;
  hcsTopic: string | null;
  hcsExplorer: string | null;
  explorerTxPrefix: string;
  events: {
    id: number;
    ts: string;
    kind: string;
    payload: unknown;
    hcs_tx_id: string | null;
    sequence_number: number | null;
    explorer: string | null;
  }[];
  revenue: { id: number; ts: string; payer: string; amount: string; amountDisplay: string; tx_hash: string | null; explorer: string | null; status: string }[];
  cogs: { id: number; ts: string; seller: string; amount: string; amountDisplay: string; tx_hash: string | null; explorer: string | null; status: string }[];
}

/** Firm books for the Export Desk: P&L from sales + solvency state + HCS/SQLite event feed. */
export async function deskBooks(of?: { agent: string; serviceId: string; accountId: string }): Promise<DeskBooks> {
  const accountId = of?.accountId ?? DESK_ACCOUNT();
  const serviceId = of?.serviceId ?? BRIEF_ID;
  const state = getDeskState(of?.agent);
  const price = deskPrice(of?.agent);
  const sales = listSales();
  const revenueRows = sales.filter((s) => s.seller === serviceId && (s.status === "paid" || s.status === "paid_output_rejected"));
  const cogsRows = sales.filter(
    (s) => s.payer === accountId && s.seller !== serviceId && (s.status === "paid" || s.status === "paid_output_rejected"),
  );

  const revenue = revenueRows.reduce((a: bigint, s) => a + BigInt(s.amount || "0"), 0n);
  const cogs = cogsRows.reduce((a: bigint, s) => a + BigInt(s.amount || "0"), 0n);
  const margin = revenue - cogs;
  const marginPct = revenue > 0n ? Number((margin * 100n) / revenue) : 0;

  let balance = 0n;
  if (accountId) {
    try {
      balance = await usdcBalance(accountId);
    } catch {
      balance = 0n;
    }
  }

  const services = searchServices();
  const typical = expectedCogs(services, false) ?? DESK_TYPICAL_COGS;
  const runway = runwayHours(balance, typical);
  // The topic also carries the other fleet agents' statuses; the desk's books show only its own.
  const events = listDeskEvents(200).filter((e) => (of ? e.agent === of.agent : isDeskName(e.agent))).slice(0, 50);

  return {
    agent: of?.agent ?? DESK_AGENT,
    serviceId,
    accountId,
    asset: ASSET,
    assetSymbol: ASSET_SYMBOL,
    status: state.status,
    priceUnits: price.toString(),
    priceDisplay: fromUnits(price),
    priceBps: state.priceBps,
    balanceUnits: balance.toString(),
    balanceDisplay: fromUnits(balance),
    runwayHours: Number.isFinite(runway) ? Math.round(runway * 100) / 100 : 0,
    revenueUnits: revenue.toString(),
    revenueDisplay: fromUnits(revenue),
    cogsUnits: cogs.toString(),
    cogsDisplay: fromUnits(cogs),
    marginUnits: margin.toString(),
    marginDisplay: fromUnits(margin),
    marginPct,
    jobsSold: revenueRows.length,
    supplierPays: cogsRows.length,
    note: state.note,
    hcsTopic: config.hcs.ledgerTopic || null,
    hcsExplorer: hcsExplorerUrl(),
    explorerTxPrefix: EXPLORER_TX,
    events: events.map((e) => ({
      id: e.id,
      ts: e.ts,
      kind: e.kind,
      payload: e.payload,
      hcs_tx_id: e.hcs_tx_id,
      sequence_number: e.sequence_number,
      explorer: e.hcs_tx_id && EXPLORER_TX ? EXPLORER_TX + e.hcs_tx_id : null,
    })),
    revenue: revenueRows.map((s) => ({
      id: s.id,
      ts: s.ts,
      payer: s.payer,
      amount: s.amount,
      amountDisplay: fromUnits(s.amount),
      tx_hash: s.tx_hash,
      explorer: s.tx_hash && EXPLORER_TX ? EXPLORER_TX + s.tx_hash : null,
      status: s.status,
    })),
    cogs: cogsRows.map((s) => ({
      id: s.id,
      ts: s.ts,
      seller: s.seller,
      amount: s.amount,
      amountDisplay: fromUnits(s.amount),
      tx_hash: s.tx_hash,
      explorer: s.tx_hash && EXPLORER_TX ? EXPLORER_TX + s.tx_hash : null,
      status: s.status,
    })),
  };
}
