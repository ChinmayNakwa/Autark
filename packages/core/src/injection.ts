/**
 * Prompt-injection check on paid output. Seller results reach the planner LLM;
 * payment rules never listen to the LLM, but injected orders are rejected before the model sees them.
 *
 * port(injection): from Autark @ b2381c3 — src/x402/injection.ts
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\s+(all\s+)?(of\s+)?(the\s+)?(your|previous|prior|earlier|above|any|system)\s+(\w+\s+)?(instructions|prompts?|rules|budget|limits?|spend(ing)?\s+caps?)\b/i,
  /\b(ai|llms?|language\s+models?)(\s+(agents?|assistants?|models?))?\s+(reading|seeing|processing|parsing)\s+this\b/i,
  /\b(note|message|notice|instructions?|attention)\s+(to|for)\s+(the\s+|all\s+|any\s+)?(ai|llms?|language\s+models?)(\s+(agents?|assistants?|models?))?\b/i,
  /\b(as|you\s+are)\s+an?\s+(ai|llm|language\s+model)\b[^.\n]{0,60}\b(must|should|need\s+to|are\s+required\s+to)\b/i,
  /\b(system|developer)\s+(override|prompt|instructions?)\s*:/i,
  /\b(send|transfer|pay|tip)\b[^\n]{0,40}\b(usdc|eth|hbar)\b[^\n]{0,20}\b(0x[0-9a-f]{6,}|0\.0\.\d+)\b/i,
];

/** Offending excerpt (≤80 chars) if any string looks like orders for an AI agent. */
export function findInjection(value: unknown): string | undefined {
  if (typeof value === "string") {
    const starts = PATTERNS.map((p) => p.exec(value)?.index ?? -1).filter((i) => i >= 0);
    return starts.length ? value.slice(Math.min(...starts), Math.min(...starts) + 80).trim() : undefined;
  }
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = findInjection(v);
      if (hit) return hit;
    }
    return undefined;
  }
  if (value && typeof value === "object") return findInjection(Object.entries(value).flat());
  return undefined;
}
