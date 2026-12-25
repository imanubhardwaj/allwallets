import { createPublicClient, decodeAbiParameters, http, parseAbi, type PublicClient } from "viem";
import { arbitrum, avalanche, base, bsc, mainnet, optimism, polygon } from "viem/chains";
import { CANONICAL_TOKENS } from "./known.ts";
import { NETWORKS, short } from "./networks.ts";
import { tokenList } from "./tokens.ts";
import type { RawLog, RawTx, TokenMeta } from "./explain.ts";

const CHAINS = { ethereum: mainnet, base, arbitrum, optimism, polygon, bnb: bsc, avalanche } as const;
const clients = new Map<string, PublicClient>();

export function client(networkId: string): PublicClient {
  let c = clients.get(networkId);
  if (!c) {
    const n = NETWORKS[networkId];
    const url = process.env[n.rpcEnv] ?? n.defaultRpc;
    c = createPublicClient({ chain: CHAINS[networkId as keyof typeof CHAINS], transport: http(url, { timeout: 15_000, retryCount: 3, retryDelay: 700 }) }) as PublicClient;
    clients.set(networkId, c);
  }
  return c;
}

export class PendingError extends Error {}
/** The tx exists but this node no longer serves its receipt/state (non-archive RPC). */
export class ArchiveError extends Error {}

/**
 * "Not found" as far as this node can tell. Free non-archive RPCs (e.g. publicnode on Base/Polygon) answer an
 * unknown hash with an "archive requests require a token" error instead of null, so treat that the same way.
 */
export function isNotFound(e: unknown): boolean {
  const x = e as { name?: string; message?: string; details?: string };
  return x?.name === "TransactionNotFoundError" || /archive requests require/i.test(`${x?.details ?? ""} ${x?.message ?? ""}`);
}

const PANIC: Record<string, string> = {
  "0x01": "assertion failed", "0x11": "arithmetic overflow/underflow", "0x12": "division by zero", "0x21": "invalid enum value",
  "0x31": "pop on empty array", "0x32": "array index out of bounds", "0x41": "out of memory",
};

/** Best-effort revert reason by replaying the call just before the failing block. */
async function revertReason(c: PublicClient, tx: { from: string; to: string | null; input: string; value: bigint; gas: bigint }, blockNumber: bigint): Promise<string | null> {
  if (!tx.to) return null;
  try {
    await c.call({ account: tx.from as `0x${string}`, to: tx.to as `0x${string}`, data: tx.input as `0x${string}`, value: tx.value, gas: tx.gas, blockNumber: blockNumber - 1n });
    return null; // would succeed on replay (state-dependent failure)
  } catch (e) {
    const err = e as { walk?: (f: (x: unknown) => boolean) => { data?: string } | null; message?: string; shortMessage?: string };
    const data = (err.walk?.((x) => typeof (x as { data?: unknown })?.data === "string") as { data?: string } | null)?.data;
    const decoded = decodeRevert(data);
    if (decoded) return plainReason(decoded);
    const m = /execution reverted(?::\s*([^\n]+))?/i.exec(err.message ?? "");
    return plainReason(m?.[1]);
  }
}

/** Cheap existence probe (one RPC call) used for network auto-detection. */
export async function txExists(networkId: string, hash: string): Promise<boolean> {
  try {
    await client(networkId).getTransaction({ hash: hash as `0x${string}` });
    return true;
  } catch (e) {
    if (isNotFound(e)) return false;
    throw e;
  }
}

/** Fetch everything the pure explainer needs. Returns null if the tx doesn't exist on this network. */
export async function fetchRawTx(networkId: string, hash: string): Promise<RawTx | null> {
  const c = client(networkId);
  let tx;
  try {
    tx = await c.getTransaction({ hash: hash as `0x${string}` });
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
  if (tx.blockNumber == null) throw new PendingError("Transaction is still pending");
  let receipt;
  try {
    receipt = await c.getTransactionReceipt({ hash: hash as `0x${string}` });
  } catch (e) {
    // tx.blockNumber is set, so it IS mined: a missing receipt means this node has pruned it.
    if ((e as Error).name === "TransactionReceiptNotFoundError" || isNotFound(e)) throw new ArchiveError("Receipt unavailable on this RPC");
    throw e;
  }
  const bn = receipt.blockNumber;
  const block = await c.getBlock({ blockNumber: bn, includeTransactions: true }).catch(() => null);
  const sender = tx.from.toLowerCase();
  const sameSender = block ? block.transactions.filter((t) => typeof t !== "string" && t.from.toLowerCase() === sender).length : 0;

  let senderNativeDelta: bigint | null = null;
  try {
    const [after, before] = await Promise.all([c.getBalance({ address: tx.from, blockNumber: bn }), c.getBalance({ address: tx.from, blockNumber: bn - 1n })]);
    senderNativeDelta = after - before;
  } catch { /* historic state not available on this RPC; inference simply won't run */ }

  const status = receipt.status === "success" ? "success" : "reverted";
  const logs: RawLog[] = receipt.logs.map((l) => ({ address: l.address, topics: l.topics as string[], data: l.data, logIndex: l.logIndex }));

  return {
    network: networkId, hash: tx.hash, from: tx.from, to: tx.to ?? null, value: tx.value, input: tx.input,
    status, blockNumber: bn, timestamp: block ? Number(block.timestamp) : null,
    gasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice,
    l1Fee: (receipt as unknown as { l1Fee?: bigint | null }).l1Fee ?? null,
    contractAddress: receipt.contractAddress ?? null, logs,
    revertReason: status === "reverted" ? await revertReason(c, tx, bn) : null,
    senderNativeDelta, senderHasOtherTxInBlock: sameSender > 1,
  };
}

const ABI = parseAbi(["function symbol() view returns (string)", "function decimals() view returns (uint8)"]);
const metaCache = new Map<string, TokenMeta[string]>();
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";

/** What to call a token nobody has reviewed. Its own name is only repeated when it poses as a well-known token, so the fake can be pointed out. */
function unreviewedName(networkId: string, address: string, claimed: string): string {
  const known = Object.keys(CANONICAL_TOKENS[NETWORKS[networkId].chainId] ?? {}).find((s) => s === claimed.trim().toUpperCase());
  return known ?? `unlisted token ${short(address)}`;
}

/** Symbol + decimals for every token contract that emitted a log. Cached forever (immutable enough). */
export function fetchTokenMeta(networkId: string, logs: RawLog[]): Promise<TokenMeta> {
  // Permit2 events name the token in a topic rather than as the emitter.
  return fetchTokenMetaFor(networkId, logs.filter((l) => l.topics.length >= 2).flatMap((l) => (l.topics.length === 4 && l.address.toLowerCase() === PERMIT2 ? ["0x" + l.topics[2].slice(26)] : [l.address])));
}

export async function fetchTokenMetaFor(networkId: string, tokens: string[]): Promise<TokenMeta> {
  const addrs = [...new Set(tokens.map((a) => a.toLowerCase()))];
  const out: TokenMeta = {};
  const missing: string[] = [];
  for (const a of addrs) {
    const hit = metaCache.get(`${networkId}:${a}`);
    if (hit) out[a] = hit; else missing.push(a);
  }
  if (missing.length) {
    const c = client(networkId);
    const listed = await tokenList(networkId).catch(() => new Map<string, { symbol: string }>());
    const res = await c.multicall({
      allowFailure: true,
      contracts: missing.flatMap((a) => [
        { address: a as `0x${string}`, abi: ABI, functionName: "symbol" as const },
        { address: a as `0x${string}`, abi: ABI, functionName: "decimals" as const },
      ]),
    }).catch(() => null);
    missing.forEach((a, i) => {
      const sym = res?.[i * 2], dec = res?.[i * 2 + 1];
      if (sym?.status === "success" && typeof sym.result === "string" && sym.result) {
        const known = dec?.status === "success";
        const m: TokenMeta[string] = { symbol: listed.get(a)?.symbol ?? unreviewedName(networkId, a, sym.result), decimals: known ? Number(dec.result) : 18, ...(known ? {} : { decimalsUnknown: true }) };
        out[a] = m;
        if (listed.size) metaCache.set(`${networkId}:${a}`, m); // without the list, a real token would stay "unlisted"
      }
    });
  }
  return out;
}

export interface Call { to: string | null; value: bigint; data: string }
export interface Simulation {
  block: bigint;
  gasUsed: bigint;
  gasPrice: bigint | null;
  logs: RawLog[];
  nativeTransfers: { from: string; to: string; value: bigint }[];
  /** Index and reason of the first call that fails, if any. */
  failure: { index: number; reason: string | null } | null;
}

const NATIVE_LOG = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"; // pseudo-address eth_simulateV1 uses for native transfers
interface SimCall { status: string; gasUsed: string; logs?: { address: string; topics: string[]; data: string }[]; returnData?: string; error?: { message?: string } }

/** Runs the calls in order against the latest block, without sending anything. */
export async function simulate(networkId: string, from: string, calls: Call[]): Promise<Simulation> {
  const c = client(networkId);
  const request = c.request as (a: { method: string; params: unknown[] }) => Promise<unknown>;
  const [blocks, gasPrice] = await Promise.all([
    request({
      method: "eth_simulateV1",
      params: [{
        blockStateCalls: [{ calls: calls.map((x) => ({ from, ...(x.to ? { to: x.to } : {}), value: `0x${x.value.toString(16)}`, input: x.data })) }],
        traceTransfers: true, validation: false,
      }, "latest"],
    }) as Promise<{ number: string; calls: SimCall[] }[]>,
    c.getGasPrice().catch(() => null),
  ]);
  const [block] = blocks;
  if (!block || block.calls?.length !== calls.length) throw new Error("Unexpected simulation response");
  const logs: RawLog[] = [];
  const nativeTransfers: Simulation["nativeTransfers"] = [];
  let failure: Simulation["failure"] = null;
  block.calls.forEach((r, index) => {
    if (r.status !== "0x1") failure ??= { index, reason: plainReason(decodeRevert(r.returnData)) ?? cleanReason(r.error?.message) };
    for (const l of r.logs ?? []) {
      if (l.address.toLowerCase() === NATIVE_LOG) nativeTransfers.push({ from: "0x" + l.topics[1].slice(26), to: "0x" + l.topics[2].slice(26), value: BigInt(l.data) });
      else logs.push({ address: l.address, topics: l.topics, data: l.data, logIndex: logs.length });
    }
  });
  return { block: BigInt(block.number), gasUsed: block.calls.reduce((n, r) => n + BigInt(r.gasUsed), 0n), gasPrice, logs, nativeTransfers, failure };
}

const cleanReason = (m?: string) => /OutOfFunds|insufficient (funds|balance) for/i.test(m ?? "") ? "the wallet doesn't have enough to send that amount" : plainReason(m);

/** Contracts write their own error text, so it's translated when familiar and left out when not. */
function plainReason(text?: string | null): string | null {
  if (!text) return null;
  if (/allowance/i.test(text)) return "the app isn't allowed to spend enough of this token";
  if (/exceeds balance|insufficient balance|transfer amount exceeds/i.test(text)) return "there isn't enough of the token in the wallet";
  if (/expired|deadline/i.test(text)) return "it expired before it went through";
  if (/slippage|INSUFFICIENT_OUTPUT|Too little received|Too much requested|min.?return/i.test(text)) return "the price moved too far";
  if (/\bSTF\b|TRANSFER_FROM_FAILED|TransferHelper/i.test(text)) return "the token transfer failed";
  if (/^panic: [\w /-]+$/.test(text)) return text;
  return "the contract gave an error this tool doesn't recognise";
}

function decodeRevert(data?: string): string | null {
  try {
    if (data?.startsWith("0x08c379a0")) return decodeAbiParameters([{ type: "string" }], ("0x" + data.slice(10)) as `0x${string}`)[0].slice(0, 200);
    if (data?.startsWith("0x4e487b71")) { const code = "0x" + BigInt("0x" + data.slice(10)).toString(16).padStart(2, "0"); return `panic: ${PANIC[code] ?? code}`; }
  } catch { /* not a standard revert payload */ }
  return null;
}

export type AddressKind = "contract" | "wallet" | "unknown";

/** Whether each address has contract code. An EIP-7702 delegated account is still someone's wallet. */
export async function fetchAddressKinds(networkId: string, addresses: string[]): Promise<Record<string, AddressKind>> {
  const c = client(networkId);
  const unique = [...new Set(addresses.map((a) => a.toLowerCase()))];
  return Object.fromEntries(await Promise.all(unique.map(async (a): Promise<[string, AddressKind]> => {
    try {
      const code = await c.getCode({ address: a as `0x${string}` });
      return [a, !code || code === "0x" || code.toLowerCase().startsWith("0xef0100") ? "wallet" : "contract"];
    } catch { return [a, "unknown"]; }
  })));
}
