# Builder feedback

## Bloxchain Protocol (`@bloxchain/sdk` 2.0.2, `@bloxchain/contracts` 2.0.0, Sepolia)

What we built: a BasicAccount (the "Warden") that holds scoped ENSv2 resolver roles for a fleet of agents. The agent
key's routine record edits run at once, its payee changes are held for the owner, and both kinds of refusal (Bloxchain
`NoPermission`, and ENS refusing inside a `FAILED` record) happen on-chain. See [`docs/BLOXCHAIN.md`](docs/BLOXCHAIN.md).

### What worked well

- **`flowReadiness` / `formatFlowReadiness`.** One call that names every missing schema, whitelist row and grant, and
  fails closed. It turned "why does this revert" into a checklist before spending gas.
- **"Five things the revert will teach you".** Whitelist ≠ permission, self-referencing handlers for runtime-registered
  selectors, and "one role may not hold both halves" were each exactly the wall we would have hit.
- **Policy by omission.** Registering `setAddress` with no request-and-approve action means *no* role can ever be given a
  way to skip review. That is a stronger guarantee than "nobody was granted it", and it is one line of setup.
- **Target + selector rules compose well with ENSv2's per-key resolver roles.** Bloxchain decides how a change happens;
  ENS decides which records the account may touch. Neither has to see the other's arguments.
- **`readInnerOutcomes`** with the raw `result`: we decode the target's revert (`EACUnauthorizedAccountRoles`) straight
  from the receipt.

### Where we lost time

1. **The mint simulates as `OperationFailed()` on RPCs that cap `eth_call` gas.** `ethereum-sepolia-rpc.publicnode.com`
   (a common default) reverted the ~77M-gas `cloneBloxDeterministic` simulation at every gas limit, even though the
   mint itself is fine; Tenderly's public gateway simulated it, and the real send succeeded. The error points at a
   failed `initialize`, which sends you looking for a bad argument. Suggestion: when the factory simulation fails with
   `OperationFailed`, have the SDK say that the RPC may cap call gas and suggest `simulationMode: 'skip'` or another RPC.
2. **Gas estimation under-provisions meta-transactions whose inner call can fail.** Our first guard config batch mined
   `success` with its inner record `FAILED` and empty returndata: the estimate was the smallest gas at which the
   *outer* call succeeds, and an out-of-gas inner call does not revert it. We now send every account call with a fixed, generous gas
   limit (8M for request-and-approve, 20M for config batches; only gas used is paid). Suggestion: add
   headroom to estimates on these entry points by default, or flag "FAILED with empty returndata" as a likely gas
   problem in `waitForTransactionAndAssertInner`.
3. **Read-after-write on load-balanced RPCs.** Right after a cancel, `getPendingTransactions` still returned the
   cancelled id from a node a block behind. Not a protocol issue, but worth a note next to "a mined receipt is not a
   result".

### Small things

- The `InnerTxOutcome.result` and `failure` fields are exactly what an integrator needs; they deserve an example.
- A custom role needs a grant on the handler as well as on the execution selector
  (`_validateExecutionAndHandlerPermissions`). We found it in the docs before it cost a revert, but the owner and
  broadcaster "just work" because the definitions pre-grant them the handlers, so a sentence in the runtime-role
  example (grant `REQUEST_AND_APPROVE_EXECUTION_SELECTOR` / `EXECUTE_WITH_TIMELOCK_SELECTOR` too) would help.
