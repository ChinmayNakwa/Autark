import {
  GuardController,
  MetaTransactionSigner,
  TxAction,
  metaTxDeadlineFor,
  type Address,
  type Hex,
  type PublicClient,
  type Chain,
} from "@bloxchain/sdk";

/**
 * Any key signs a new meta-transaction (request-and-approve) the same way as Bloxchain's provision-account script:
 * contract builds the digest, we sign that hash directly (no EIP-191 prefix). The broadcaster submits the result.
 * The fleet's ENS Warden uses this for its agent key; the WETH demo for the owner.
 */
export async function signRequestAndApprove(args: {
  publicClient: PublicClient;
  account: Address;
  chain: Chain;
  signerAddress: Address;
  signerKey: Hex;
  handlerSelector: Hex;
  operationType: Hex;
  target: Address;
  executionSelector: Hex;
  executionParams: Hex;
  gasLimit: bigint;
  /** How long the signature stays valid; default one hour. */
  ttlSeconds?: number;
}) {
  const base = new GuardController(args.publicClient, undefined, args.account, args.chain);
  base.setReadSender(args.signerAddress);

  const deadline = await metaTxDeadlineFor(args.publicClient, args.ttlSeconds ?? 3600);
  const metaTxParams = await base.createMetaTxParams(
    args.account,
    args.handlerSelector,
    TxAction.SIGN_META_REQUEST_AND_APPROVE,
    deadline,
    0n,
    args.signerAddress,
  );

  const signer = new MetaTransactionSigner(args.publicClient, undefined, args.account, args.chain);
  const unsigned = await signer.createUnsignedMetaTransactionForNew(
    {
      requester: args.signerAddress,
      target: args.target,
      value: 0n,
      gasLimit: args.gasLimit,
      operationType: args.operationType,
      executionSelector: args.executionSelector,
      executionParams: args.executionParams,
    },
    metaTxParams,
  );

  return signer.signMetaTransaction(unsigned, args.signerAddress, args.signerKey);
}

/** The owner signs a request-and-approve. */
export function signAsOwner(args: {
  publicClient: PublicClient;
  account: Address;
  chain: Chain;
  ownerAddress: Address;
  ownerKey: Hex;
  handlerSelector: Hex;
  operationType: Hex;
  target: Address;
  executionSelector: Hex;
  executionParams: Hex;
  gasLimit: bigint;
}) {
  const { ownerAddress, ownerKey, ...rest } = args;
  return signRequestAndApprove({ ...rest, signerAddress: ownerAddress, signerKey: ownerKey });
}
