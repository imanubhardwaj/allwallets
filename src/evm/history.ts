// Transaction history needs an indexer. Routescan is free without a key for some chains; Etherscan covers the rest with a key.
import { formatTokenAmount } from "./explain.ts";
import { SourceError, fetchJson } from "../http-json.ts";
import type { Activity, Movement } from "../types.ts";
import { SELECTORS } from "./known.ts";
import { NETWORKS } from "./networks.ts";
import { tokenList, type Token } from "./tokens.ts";

const KEYLESS = new Set(["ethereum", "avalanche"]);
export const hasHistory = (networkId: string) => KEYLESS.has(networkId) || Boolean(process.env.ETHERSCAN_API_KEY);

export interface Row { hash: string; timeStamp: string; from: string; to: string; value: string; input?: string; isError?: string; gasUsed?: string; gasPrice?: string; contractAddress?: string }

export async function rows(networkId: string, action: "txlist" | "tokentx" | "txlistinternal", address: string, size: number, page = 1): Promise<Row[]> {
  const { chainId } = NETWORKS[networkId], key = process.env.ETHERSCAN_API_KEY;
  const query = new URLSearchParams({ module: "account", action, address, page: String(page), offset: String(size), sort: "desc" });
  const base = key ? `https://api.etherscan.io/v2/api?chainid=${chainId}&apikey=${encodeURIComponent(key)}&` : `https://api.routescan.io/v2/network/mainnet/evm/${chainId}/etherscan/api?`;
  const r = await fetchJson(`${base}${query}`) as { status?: string; message?: string; result?: unknown };
  if (Array.isArray(r.result) && (r.status === "1" || r.result.length === 0)) return r.result as Row[];
  throw new SourceError(key ? "Etherscan refused the request. Its free plan doesn't cover every chain" : "the history service refused the request");
}

/** Joins the three lists into one entry per transaction, seen from `owner`. */
export function combine(networkId: string, owner: string, lists: { txs: Row[]; tokens: Row[]; internal: Row[] }, listed: Map<string, Token>): Activity[] {
  const net = NETWORKS[networkId], me = owner.toLowerCase();
  const entries = new Map<string, { row: Row; tx?: Row; sums: Map<string, { symbol: string; decimals: number; raw: bigint }>; unlisted: number }>();
  const entry = (row: Row) => { let e = entries.get(row.hash); if (!e) entries.set(row.hash, e = { row, sums: new Map(), unlisted: 0 }); return e; };
  const add = (row: Row, key: string, symbol: string, decimals: number) => {
    const { sums } = entry(row), sum = sums.get(key) ?? { symbol, decimals, raw: 0n };
    if (row.from.toLowerCase() === me) sum.raw -= BigInt(row.value);
    if (row.to?.toLowerCase() === me) sum.raw += BigInt(row.value);
    sums.set(key, sum);
  };
  for (const row of lists.txs) { entry(row).tx = row; if (row.isError !== "1") add(row, "native", net.nativeSymbol, 18); }
  for (const row of lists.internal) if (row.isError !== "1") add(row, "native", net.nativeSymbol, 18);
  for (const row of lists.tokens) {
    const token = listed.get((row.contractAddress ?? "").toLowerCase());
    // Zero-value transfers are a trick to plant lookalike addresses in your history.
    if (row.value === "0") { entry(row).unlisted++; continue; }
    if (token) add(row, token.address, token.symbol, token.decimals); else entry(row).unlisted++;
  }
  return [...entries].map(([hash, e]): Activity => {
    const mine = e.tx?.from.toLowerCase() === me, failed = e.tx?.isError === "1", input = e.tx?.input ?? "0x";
    const movements: Movement[] = [...e.sums.values()].filter((s) => s.raw !== 0n).map((s) => ({ direction: s.raw > 0n ? "in" : "out", amount: formatTokenAmount(s.raw < 0n ? -s.raw : s.raw, s.decimals), symbol: s.symbol }));
    return {
      chain: net.name, id: hash, time: new Date(Number(e.row.timeStamp) * 1000).toISOString(), status: failed ? "failed" : "ok",
      action: mine && input.length >= 10 ? SELECTORS[input.slice(0, 10).toLowerCase()] ?? "used an app" : null, movements,
      fee: mine && e.tx!.gasUsed && e.tx!.gasPrice ? `${formatTokenAmount(BigInt(e.tx!.gasUsed) * BigInt(e.tx!.gasPrice), 18)} ${net.nativeSymbol}` : null,
      unlisted: e.unlisted, url: `${net.explorer}/tx/${hash}`,
    };
  }).sort((a, b) => b.time!.localeCompare(a.time!));
}

const PAGE = 200;
export async function evmActivity(networkId: string, owner: string, limit: number): Promise<{ items: Activity[]; hidden: number }> {
  const [txs, tokens, internal, listed] = await Promise.all([rows(networkId, "txlist", owner, PAGE), rows(networkId, "tokentx", owner, PAGE), rows(networkId, "txlistinternal", owner, PAGE), tokenList(networkId)]);
  // Each list reaches back a different distance. Before the shortest one ends, entries could be missing a side.
  const since = Math.max(0, ...[txs, tokens, internal].filter((l) => l.length >= PAGE).map((l) => Number(l.at(-1)!.timeStamp)));
  const all = combine(networkId, owner, { txs, tokens, internal }, listed).filter((a) => Date.parse(a.time!) / 1000 >= since);
  const spam = (a: Activity) => !a.movements.length && a.unlisted > 0 && a.action === null;
  return { items: all.filter((a) => !spam(a)).slice(0, limit), hidden: all.filter(spam).length };
}
