import { PaymentScheduler, PRIORITY_WEIGHTS, type CallRequest, type ContentionEvent, type PriorityFactor, type QueueInfo, type Slot } from "@autark/core";
import { MAX_PRICE_UNITS } from "../config.js";

export { PaymentScheduler, PRIORITY_WEIGHTS, type CallRequest, type ContentionEvent, type PriorityFactor, type QueueInfo, type Slot };

export const scheduler = new PaymentScheduler(
  Number(process.env.PAY_SLOTS_PER_WALLET ?? 5),
  Number(process.env.PAY_SLOTS_PER_SELLER ?? 4),
  30_000,
  () => Date.now(),
  MAX_PRICE_UNITS,
);
