import { type Hex, encodeFunctionData } from "viem";
import { permissionedResolverAbi } from "./abi.js";
import type { AgentRecords } from "./records.js";
import { dnsEncode } from "./resolve.js";

/** The resolver calls that write one name's records, for `multicall` (one transaction for many names). */
export function recordCalls(name: string, r: AgentRecords): Hex[] {
  const dns = dnsEncode(name);
  return [
    ...Object.entries(r.texts).map(([key, value]) => encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dns, key, value] })),
    ...r.addresses.map((a) => encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setAddress", args: [dns, a.coinType, a.address] })),
    ...Object.entries(r.data).map(([key, value]) => encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setData", args: [dns, key, value] })),
  ];
}

export const textCall = (name: string, key: string, value: string): Hex =>
  encodeFunctionData({ abi: permissionedResolverAbi, functionName: "setText", args: [dnsEncode(name), key, value] });
