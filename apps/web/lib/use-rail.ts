"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useInfo } from "./hooks";
import { DEFAULT_RAIL, type Rail, railFromInfo, setRail } from "./rail";

const noop = () => () => {};

/** false while the page is hydrating (and on the server), true afterwards. */
export const useHydrated = () =>
  useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );

/**
 * The rail from /api/info. While the page hydrates it is the default, so the first client render matches the server's
 * HTML; the real values follow one render later.
 */
export function useRail(): Rail {
  const { data } = useInfo();
  const hydrated = useHydrated();
  return hydrated ? railFromInfo(data) : DEFAULT_RAIL;
}

/** Keeps the module-wide rail (used by plain format helpers) in step with /api/info, after render. */
export function useSyncRail() {
  const { data } = useInfo();
  useEffect(() => {
    if (data) setRail(railFromInfo(data));
  }, [data]);
}
