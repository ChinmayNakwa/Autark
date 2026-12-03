"use client";

import { useSyncRail } from "@/lib/use-rail";

/** Loads /api/info once per page so amounts and explorer links follow the server's payment rail. Renders nothing. */
export function RailSync() {
  useSyncRail();
  return null;
}
