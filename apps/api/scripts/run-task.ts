// Usage: npm run task -w @autark/api -- "<task in plain language>" [budget] [maxConcurrency] [--dry] [--legacy]
//   budget    in the payment asset (display units), default 0.05
//   --dry     plan and quote only; nothing is paid
//   --legacy  use only the built-in books pipeline (no LLM planning)
import { ASSET_SYMBOL, fromUnits } from "../src/config.js";
import { runTask } from "./lib.js";

const args = process.argv.slice(2);
const flags = args.filter((a) => a.startsWith("--"));
const [task, budget = "0.05", conc = "3"] = args.filter((a) => !a.startsWith("--"));
if (!task) {
  console.log(
    'Usage: npm run task -w @autark/api -- "From pages 1 to 4 of books.toscrape.com, find the three cheapest 5-star books, give their prices in rupees, and summarise each description in Hindi." 0.05 3 [--dry] [--legacy]',
  );
  process.exit(1);
}
const run = await runTask(task, budget, Number(conc), false, { dryRun: flags.includes("--dry"), mode: flags.includes("--legacy") ? "legacy" : undefined });
console.log(`\n${run.explanation}`);
if (run.quote) console.log(`\nQuote: about ${fromUnits(run.quote.total)} ${ASSET_SYMBOL} (${run.quote.lines.length} paid call(s))\n${run.quote.note}`);
console.log(`\nResult:\n${JSON.stringify(run.result, null, 2)}`);
