import useSWR from "swr";
import { fetcher, servicesUrl, type ServiceQuery } from "./api";
import type {
  AgentWalletInfo,
  CfoView,
  AttackSummary,
  CompareResponse,
  EnsWatcherView,
  FleetView,
  GovernanceView,
  WardenView,
  Info,
  QueueStatus,
  StakeOverview,
  LedgerResponse,
  Run,
  DeskBooks,
  SalesResponse,
  ServicesResponse,
} from "./types";

export function useInfo() {
  return useSWR<Info>("/api/info", fetcher, { refreshInterval: 15000 });
}

export function useServices(q: ServiceQuery = {}) {
  return useSWR<ServicesResponse>(servicesUrl(q), fetcher, {
    keepPreviousData: true,
  });
}

export function useLedger(runId?: string) {
  return useSWR<LedgerResponse>(
    `/registry/ledger${runId ? `?runId=${runId}` : ""}`,
    fetcher,
    { refreshInterval: 4000 },
  );
}

export function useSales() {
  return useSWR<SalesResponse>("/registry/sales", fetcher, {
    refreshInterval: 4000,
  });
}

/** Export Desk firm books: P&L, runway, solvency status, HCS events. */
export function useDeskBooks() {
  return useSWR<DeskBooks>("/registry/desk/books", fetcher, {
    refreshInterval: 4000,
  });
}

export function useAttacks() {
  return useSWR<AttackSummary>("/registry/attacks", fetcher, { refreshInterval: 10000 });
}

export function useRun(id?: string | null) {
  return useSWR<Run>(id ? `/buyer/runs/${id}` : null, fetcher, {
    refreshInterval: (run) => (run && run.state !== "running" ? 0 : 1200),
  });
}

/** Side-by-side comparison of the sellers competing in one category; null category = nothing selected. */
export function useCompare(category: string | null, selected?: string | null) {
  const q = category ? `/registry/compare?category=${category}${selected ? `&selected=${encodeURIComponent(selected)}` : ""}` : null;
  return useSWR<CompareResponse>(q, fetcher, { refreshInterval: 10000, keepPreviousData: true });
}

export function useStake() {
  return useSWR<StakeOverview>("/registry/stake", fetcher, { refreshInterval: 15000 });
}

export function useQueue(active = true) {
  return useSWR<QueueStatus>(active ? "/buyer/queue" : null, fetcher, { refreshInterval: 1500 });
}

/** The signed-in user's agent wallet (address, balance, spend cap). Pass false while signed out. */
export function useAgentWallet(enabled: boolean) {
  return useSWR<AgentWalletInfo>(enabled ? "/agent" : null, fetcher, { refreshInterval: 8000 });
}

/** The agent fleet on ENS: each name's records, the listing it drives, and what the ENS check refused. */
export function useCfo() {
  return useSWR<CfoView>("/registry/cfo", fetcher, { refreshInterval: 15000 });
}

/** The spawn / prune review queue and the allowed vs rejected log. */
export function useGovernance() {
  return useSWR<GovernanceView>("/registry/governance", fetcher, { refreshInterval: 10000 });
}

/** The Bloxchain Warden: its account, rules and the requests held on it (read from Sepolia, cached 15 s). */
export function useWarden() {
  return useSWR<WardenView>("/registry/governance/warden", fetcher, { refreshInterval: 15000 });
}

export function useEnsWatcher() {
  return useSWR<EnsWatcherView>("/registry/ens/watcher", fetcher, { refreshInterval: 10000 });
}

export function useFleet() {
  return useSWR<FleetView>("/registry/ens/fleet", fetcher, { refreshInterval: 10000 });
}
