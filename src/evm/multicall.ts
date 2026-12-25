import { decodeFunctionResult, encodeFunctionData, parseAbi, type Hex } from "viem";
import { pool } from "../http-json.ts";
import { client } from "./rpc.ts";

const MULTICALL = "0xcA11bde05977b3631167028862bE2a173976CA11";
const AGGREGATE = parseAbi(["struct Call { address target; bool allowFailure; bytes callData; }", "struct Result { bool success; bytes returnData; }", "function aggregate3(Call[] calls) view returns (Result[])"]);
export const ABI = parseAbi([
  "function getEthBalance(address) view returns (uint256)", "function balanceOf(address) view returns (uint256)", "function allowance(address, address) view returns (uint256)",
  "function isApprovedForAll(address, address) view returns (bool)",
]);
export const PERMIT2_ABI = parseAbi(["function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)"]);
export interface Read { to: string; data: Hex }
export const MULTICALL_ADDRESS = MULTICALL;

/** Many reads in few requests. A read that reverts gives null. If the node itself fails, this throws, so a failure never looks like a zero. */
export async function readMany(networkId: string, reads: Read[]): Promise<(Hex | null)[]> {
  const chunks = Array.from({ length: Math.ceil(reads.length / 400) }, (_, i) => reads.slice(i * 400, i * 400 + 400));
  const results = await pool(chunks, 3, (chunk) => client(networkId).readContract({ address: MULTICALL, abi: AGGREGATE, functionName: "aggregate3", args: [chunk.map((r) => ({ target: r.to as Hex, allowFailure: true, callData: r.data }))] }));
  return results.flat().map((r) => (r.success && r.returnData.length >= 66 ? r.returnData : null));
}
export const read = (functionName: "getEthBalance" | "balanceOf" | "allowance" | "isApprovedForAll", to: string, ...args: string[]): Read => ({ to, data: encodeFunctionData({ abi: ABI, functionName, args } as Parameters<typeof encodeFunctionData>[0]) });
export const toBig = (h: Hex | null) => (h ? BigInt(h.slice(0, 66)) : null);
export const permit2Read = (to: string, owner: string, token: string, spender: string): Read => ({ to, data: encodeFunctionData({ abi: PERMIT2_ABI, functionName: "allowance", args: [owner as Hex, token as Hex, spender as Hex] }) });
export const permit2Result = (h: Hex) => decodeFunctionResult({ abi: PERMIT2_ABI, functionName: "allowance", data: h });
