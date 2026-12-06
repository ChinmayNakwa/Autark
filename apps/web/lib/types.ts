// The shapes themselves live in @autark/wire, shared with the API. Only code that runs stays here.
import type { AgentResult, RunResult } from "@autark/wire";

export type * from "@autark/wire";

export const isAgentResult = (r: RunResult | AgentResult): r is AgentResult =>
  typeof (r as AgentResult).answer === "string" && "outputs" in r;
