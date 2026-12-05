import { EngineBlox, GUARD_CONTROLLER_FUNCTION_SELECTORS as GC, TxAction } from "@bloxchain/sdk";
import { coinTypeForChain, hederaChainId } from "@autark/ens";
import { type Hex, keccak256, toFunctionSelector, toHex } from "viem";

/**
 * What the Warden may do, as data. Bloxchain decides *how* a call happens (at once, held for review, or refused) by
 * target contract and function selector; ENS decides *which* records the account may touch, by record key. The two
 * together give:
 *
 *   setText on the fleet resolver     agent signs, broadcaster submits, runs at once        (routine edits)
 *   setAddress on the fleet resolver  agent can only request it; it waits for the owner     (payee changes)
 *   setAddress without review         refused on-chain by Bloxchain (no such action)
 *   setText on a key it holds no role on (the fleet list)  refused on-chain by ENS
 *   anything else                     refused on-chain by Bloxchain (target not whitelisted)
 */

export const SET_TEXT_SIG = "setText(bytes,string,string)";
export const SET_ADDRESS_SIG = "setAddress(bytes,uint256,bytes)";
export const SET_TEXT = toFunctionSelector(SET_TEXT_SIG);
export const SET_ADDRESS = toFunctionSelector(SET_ADDRESS_SIG);

export const OP_TEXT = "ENS_TEXT_EDIT";
export const OP_PAYEE = "ENS_PAYEE_CHANGE";
export const opType = (name: string): Hex => keccak256(toHex(name));

/** The custom role the agent key holds. */
export const AGENT_ROLE_NAME = "FLEET_AGENT";
export const AGENT_ROLE = keccak256(toHex(AGENT_ROLE_NAME));

/** Text keys the Warden holds an ENS role on: routine, low-risk records. The fleet list (agent-fleet) is not one. */
export const WARDEN_TEXT_KEYS = ["description", "agent-endpoint[web]"] as const;
/** The payee address record (ENSIP-11 coin type of Hedera testnet). */
export const PAYEE_COIN_TYPE = coinTypeForChain(hederaChainId("hedera:testnet"));

const bits = (...actions: number[]) => actions.reduce((m, a) => m | (1 << a), 0);

/** Each function's supported actions when registered on the account. setAddress has no request-and-approve. */
export const FUNCTIONS = [
  { signature: SET_TEXT_SIG, selector: SET_TEXT, operation: OP_TEXT, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE, TxAction.EXECUTE_META_REQUEST_AND_APPROVE] },
  {
    signature: SET_ADDRESS_SIG,
    selector: SET_ADDRESS,
    operation: OP_PAYEE,
    actions: [
      TxAction.EXECUTE_TIME_DELAY_REQUEST,
      TxAction.EXECUTE_TIME_DELAY_APPROVE,
      TxAction.EXECUTE_TIME_DELAY_CANCEL,
      TxAction.SIGN_META_APPROVE,
      TxAction.SIGN_META_CANCEL,
      TxAction.EXECUTE_META_APPROVE,
      TxAction.EXECUTE_META_CANCEL,
    ],
  },
] as const;

export interface Grant {
  role: Hex;
  roleName: string;
  selector: Hex;
  actions: number[];
  /** Self-reference for the functions registered here; read from the schema for built-in handlers. */
  builtin: boolean;
}

/**
 * The grants the policy needs. The owner and broadcaster already hold the built-in handler grants
 * (GuardControllerDefinitions); the agent role needs its two handlers granted too.
 */
export const GRANTS: Grant[] = [
  // Routine text edits: the agent signs, the broadcaster submits.
  { role: AGENT_ROLE, roleName: AGENT_ROLE_NAME, selector: SET_TEXT, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE], builtin: false },
  { role: AGENT_ROLE, roleName: AGENT_ROLE_NAME, selector: GC.REQUEST_AND_APPROVE_EXECUTION_SELECTOR, actions: [TxAction.SIGN_META_REQUEST_AND_APPROVE], builtin: true },
  { role: EngineBlox.BROADCASTER_ROLE, roleName: "BROADCASTER", selector: SET_TEXT, actions: [TxAction.EXECUTE_META_REQUEST_AND_APPROVE], builtin: false },
  // Payee changes: the agent may only request; the owner signs the approval or cancel, the broadcaster submits it.
  { role: AGENT_ROLE, roleName: AGENT_ROLE_NAME, selector: SET_ADDRESS, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST], builtin: false },
  { role: AGENT_ROLE, roleName: AGENT_ROLE_NAME, selector: GC.EXECUTE_WITH_TIMELOCK_SELECTOR, actions: [TxAction.EXECUTE_TIME_DELAY_REQUEST], builtin: true },
  { role: EngineBlox.OWNER_ROLE, roleName: "OWNER", selector: SET_ADDRESS, actions: [TxAction.SIGN_META_APPROVE, TxAction.SIGN_META_CANCEL], builtin: false },
  { role: EngineBlox.BROADCASTER_ROLE, roleName: "BROADCASTER", selector: SET_ADDRESS, actions: [TxAction.EXECUTE_META_APPROVE, TxAction.EXECUTE_META_CANCEL], builtin: false },
];

export const grantBitmap = (g: Grant) => bits(...g.actions);

/** One Bloxchain record, read back from the account, in the words the Governance page uses. */
export interface WardenRecord {
  txId: string;
  status: "pending" | "executing" | "cancelled" | "completed" | "failed" | "unknown";
  operation: "text edit" | "payee change" | "other";
  requester: string;
  target: string;
  name: string | null;
  key: string | null;
  value: string | null;
  /** When the direct path may approve; the owner's signed approval does not wait for it. */
  releaseTime: string | null;
}

export const STATUS_NAMES: WardenRecord["status"][] = ["unknown", "pending", "executing", "executing", "cancelled", "completed", "failed"];

/** How a finished record reads in the allowed vs rejected log. */
export function verdictOf(r: Pick<WardenRecord, "status">): "allowed" | "held" | "rejected" | null {
  if (r.status === "completed") return "allowed";
  if (r.status === "pending") return "held";
  if (r.status === "cancelled" || r.status === "failed") return "rejected";
  return null;
}
