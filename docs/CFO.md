# CFO: the fleet's treasury agent (Hedera, Smartest DeFi)

`cfo.autark.eth` manages the Autark fleet's reserve on Hedera testnet, in its own account `0.0.11710379`.

It has four jobs, in this order:
1. Keep every agent funded.
2. Never put the reserve into a venue that looks unsafe.
3. Earn yield on money that is truly idle, but only when the yield is worth the network fees.
4. When smart DCA is on (`CFO_DCA=1`), buy SAUCE with idle HBAR in small pieces, choosing when and how much.

An LLM proposes each move. Code enforces the limits, large moves wait for a person, and every decision is published on HCS.

Page: `/cfo` in the web app. API: `/registry/cfo`.

## What it reads

| Input | Source | Why |
|---|---|---|
| Each agent's revenue, costs and status | The desk's HCS topic `0.0.11732843`, read back from the mirror node | Forecasts each agent's runway from its own public books. If the agent reported "paused" or "insolvent", that counts too. |
| HBAR/USD, two independent sources | The network's exchange rate (mirror node) and SaucerSwap's API | Circuit breaker |
| HBAR per SAUCE, two independent pools | SaucerSwap V2 QuoterV2 `0.0.1390002` and V1 router `0.0.19264`, on-chain | Circuit breaker, plus the price before every swap |
| xSAUCE ratio and APY | Mothership `0.0.1418650` and SaucerSwap stats | The yield, and whether the vault lost SAUCE |
| Bonzo Lend state | LendingPool, data provider, oracle, and a simulated deposit | Whether Bonzo can be used at all |

**It pays for its market data.** Every decision buys these numbers from `defi-pulse`, a seller in the fleet, over x402 at 2,000 tinybars per look, paid from the CFO's own account. Other teams' agents can buy the same feed.

## How it decides

1. **Forecast.** For each agent: spending per hour over the last 24 h, and runway (balance ÷ spending). It plans on the lower of its own runway estimate and the one the agent reports.
2. **Venue health (the circuit breaker).** xSAUCE is `unsafe` when any of these hold:
   - The two HBAR/USD sources differ by more than 5%.
   - The V1 and V2 SAUCE pools differ by more than 20%. Testnet pools sit about 13% apart because nobody arbitrages them.
   - The V2 price moved more than 10% since the last decision's look. The page's polling never updates that remembered price, so it cannot hide a sudden move.
   - The xSAUCE ratio fell. It only ever rises, so a fall means the vault lost SAUCE.

   A missing source makes the venue `degraded`: no new money goes in, but there's no forced exit. Bonzo is `unsafe` unless its pool is live, its oracle answers, and a simulated deposit from the CFO goes through.
3. **Proposal.** The facts and a rule-based baseline go to the LLM, which picks one action from a fixed list and writes down why. The actions are: hold (also how it waits), buy, stake, unstake, top up an agent, and sweep an agent's surplus. A reply outside that list, or no reply, falls back to the rule baseline, and the decision says so.
4. **Safety does not wait for a model.** If xSAUCE is `unsafe` and money is staked, the exit is decided by code.
5. **Guardrails** (`model.ts` `checkAction`, all unit-tested):

   | Limit | Default |
   |---|---|
   | Largest single move | 5 HBAR |
   | A person must approve moves above | 2 HBAR |
   | Kept liquid at all times | 3 HBAR |
   | Cooldown between moves | 5 min |
   | Slippage cap | 3% |
   | Stake only if venue is | `ok` |
   | Stake only if 30 days of yield covers the round trip's fees | 4 calls × ~1.3 HBAR |

   Two exceptions:
   - An emergency exit skips the size limit, the cooldown and the approval wait.
   - A top-up for an agent that reports itself paused or insolvent skips the cooldown.

   An approved move is checked again against fresh prices before anything is sent. Only one move waits for a person at a time; a new one that would need approval is refused and names the waiting one. A move left waiting longer than its time limit expires and can no longer be approved.
6. **Execution.** Every contract call is simulated (gas estimate) first. A call that would revert is never sent, so a refused move costs nothing. The gas limit is the estimate plus 20%, because Hedera charges at least 80% of the limit. If a move fails halfway (the swap went through, the stake did not), the decision keeps every transaction that was sent, and the cooldown still applies. A move cut off by a server restart is marked failed on the next start, with a pointer to its transactions.
7. **Audit.** Every decision is published to the CFO's own HCS topic `0.0.11743169`: its inputs, the proposal, the guardrails' verdict, the transactions, and who approved it. Only the operator's key can submit to that topic.

## Smart DCA

On every decision the CFO compares SAUCE's price with its earlier looks (kept for 7 days, at least 5 minutes apart) and measures how much it typically moves between looks. The LLM sees both numbers, the budget left and the fee, and chooses to buy, how much, or to wait. Without a model, the rule baseline waits when the price is more than 2% above average, buys the full size when it is more than 2% below, half otherwise, and halves again when a typical move is above 5%.

Code refuses a buy unless all of these hold: DCA is on, at least 3 earlier looks exist, the prices pass the circuit breaker, no agent needs money, the amount is within `CFO_DCA_MAX_HBAR` (default 1) and the 24 h total within `CFO_DCA_DAILY_HBAR` (default 3), and the gas reserve stays untouched. The cooldown and approval line apply as for any move. SAUCE it buys is kept apart: staking and unstaking never move it.

A buy is one swap: on 2026-12-06 its fee was estimated at about 0.44 testnet HBAR for a 1 HBAR buy, far more than so small a buy is likely to gain. This shows the decision, not a profit.

## Smart DCA for users: the firm's savings

Every signed-in user gets the same thing on **My firm → Money**, with their own agent wallet's HBAR, into SAUCE or HLQT: the two testnet tokens whose V1 and V2 pool prices are close enough to cross-check (`apps/api/src/dca/tokens.ts`). It needs no server setting beyond HBAR payments on testnet. It is the savings side of their firm: they set a share of their listings' earnings (default 20%), and DCA may spend only that share of the last 30 days' earnings, less what it already put into coins. Their own purchases do not count as earnings. Their agent decides only when they press **Decide now**, using their saved model or the platform's. A buy is 0.1 to 5 HBAR (default at most 1), at most 20 HBAR in 24 h, and their daily spending limit covers these buys too. Earnings are paid to the user's own wallet, so the buy is paid from the agent wallet and earnings set only how much it may be. They can sell each token back to HBAR and withdraw it as usual. The server records both prices every 10 minutes, so a new user does not wait for history.

A user's buy is checked against the token's two on-chain pools and sudden price moves. It does not use the HBAR/USD comparison, which only the treasury's staking venue needs. Each decision and its reason goes to the same HCS topic as `kind: "user-dca"`, under the agent wallet's account id.

## What testnet showed (2026-12-05)

- **Bonzo Lend testnet refuses outside depositors.** A real deposit reverted with `CALLER_NOT_AUTHORIZED` inside its aToken, its WETHGateway has no WHBAR set, and its oracle reverts. The CFO simulates a deposit on every look, so Bonzo shows as `unsafe` with that reason, and it never trusts it with money. The yield venue is SaucerSwap's xSAUCE instead.
- **Network fees outweigh the yield.** Each EVM call costs about 1.3 testnet HBAR, and xSAUCE pays about 1.7% APY. So with the break-even guard on, the CFO holds and writes down the numbers, for example: "30-day yield of ~0.007 HBAR is less than the 5.2 HBAR round trip". That is the right call. To demonstrate the venue path, the drill ran with `CFO_REQUIRE_BREAK_EVEN=0`.

Live drill (`scripts/dev/cfo-drill.ts`), with the decisions shown on `/cfo`:

| # | What happened | Transactions |
|---|---|---|
| 4 | Stake of 8 HBAR proposed: refused (above the 5 HBAR per-move limit) | none |
| 5 | Stake of 3 HBAR: waited for a person, approved, executed | [swap](https://hashscan.io/testnet/transaction/0x713d8759675060ecf9652c4a81e7173f253bbc3e045a78df788b9ca808158abc), [stake](https://hashscan.io/testnet/transaction/0xba7a18933784e900833bd1a8661e7ba15fcd26621977b891dcfb801bb65ee22f) |
| 6 | Drill pushed the SAUCE V2 price 25%: circuit breaker left xSAUCE | [unstake](https://hashscan.io/testnet/transaction/0x94d13b91fc7b5c2a98b9edf3d1cb3fb165817cb42c4c86feeab4ec668a021a0d), [swap back](https://hashscan.io/testnet/transaction/0x9c5cdc9bb7abbdb78a1e3f5a23e80f0a815242f6445d9ed9a0a9745a713a898a) |
| 7 | Top-up of the desk by 0.5 HBAR, recorded on the desk's HCS books | Hedera transfer `0.0.11684180@1796462988.539225353` |

Decisions 4–7 ran before the audit topic existed, so they are in SQLite only. Decision 8 onwards is on HCS.

## Running it

```bash
# from apps/api, once: the audit topic
npx tsx scripts/hcs-topic.ts cfo
```

```bash
# one decision now, from a script (on the page, "Decide now" works for the signed-in wallet that owns the fleet's ENS name)
curl -X POST localhost:4021/registry/cfo/tick -H "x-admin-token: $ADMIN_TOKEN" -H 'content-type: application/json' -d '{}'
```

```bash
# the full demo: refused, approved, circuit breaker, top-up
npx tsx scripts/dev/cfo-drill.ts
```

```bash
# venue check: Bonzo simulation plus a SaucerSwap round trip
npx tsx scripts/dev/cfo-spike.ts 2
```

Drills (`POST /registry/cfo/drill`) change one snapshot. They never change the stored values the breaker compares against, and every decision made on a drilled snapshot carries the drill's name, in SQLite and on HCS. The available drills are:
- `hbar_price_split`
- `sauce_pool_skew`
- `xsauce_ratio_drop`

## Code

`apps/api/src/cfo/`:

| File | What it holds |
|---|---|
| `model.ts` | The pure decision model: forecast, breaker, guardrails, rule baseline |
| `brain.ts` | The LLM's menu and reply parsing |
| `engine.ts` | The decision loop, drills, execution, approvals |
| `market.ts`, `saucerswap.ts`, `bonzo.ts`, `evm.ts` | Venue access |
| `ledger.ts` | Reads the fleet's books from HCS |
| `store.ts` | Decision log and HCS audit |
| `pulse.ts` | The `defi-pulse` seller |
| `routes.ts` | The API |

Tests are in `apps/api/tests/cfo.test.ts`.
