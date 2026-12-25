// Which apps can still move your tokens. Every result is the live allowance read from the chain, not history.
import { formatTokenAmount } from "./explain.ts";
import { rows, hasHistory } from "./history.ts";
import { ADDRESS_LABELS, labelFor } from "./known.ts";
import { permit2Read, permit2Result, read, readMany, toBig, type Read } from "./multicall.ts";
import { NETWORKS, short } from "./networks.ts";
import { tokenList } from "./tokens.ts";

const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const NOT_SPENDERS = /WETH|address/;
const HISTORY_PAGE = 1000, HISTORY_PAGES = 5;

export interface LiveApproval { chain: string; token: string; contract: string; spender: string; spenderLabel: string | null; amount: string; unlimited: boolean; nft: boolean; via: "token" | "Permit2"; exposed: { raw: bigint; decimals: number; priceId: string } | null }
export interface Candidate { token: string; spender: string; kind: "erc20" | "nft" | "permit2" }

/** Reads the approvals a wallet has sent, from the input data of its own transactions. */
export function candidatesFrom(txs: { from: string; to: string; input?: string; isError?: string }[], owner: string): Candidate[] {
  const word = (input: string, i: number) => `0x${input.slice(10 + i * 64 + 24, 10 + i * 64 + 64)}`.toLowerCase();
  return txs.flatMap((t): Candidate[] => {
    const input = (t.input ?? "").toLowerCase();
    if (t.isError === "1" || t.from.toLowerCase() !== owner.toLowerCase() || !t.to || input.length < 10 + 128) return [];
    const to = t.to.toLowerCase();
    if (input.startsWith("0x095ea7b3") || input.startsWith("0x39509351")) return [{ token: to, spender: word(input, 0), kind: "erc20" }];
    if (input.startsWith("0xa22cb465")) return [{ token: to, spender: word(input, 0), kind: "nft" }];
    if (input.startsWith("0x87517c45") && to === PERMIT2) return [{ token: word(input, 0), spender: word(input, 1), kind: "permit2" }];
    return [];
  });
}

/** full: every transaction was searched. recent: only the latest ones. known-apps: no history, so only apps on our list. */
export type Coverage = "full" | "recent" | "known-apps";
export const SEARCHED = HISTORY_PAGE * HISTORY_PAGES;

export async function evmApprovals(networkId: string, owner: string): Promise<{ approvals: LiveApproval[]; coverage: Coverage }> {
  const net = NETWORKS[networkId];
  const listed = await tokenList(networkId);
  const sent: Candidate[] = [];
  let coverage: Coverage = "known-apps";
  if (hasHistory(networkId)) {
    try {
      for (let page = 1; page <= HISTORY_PAGES && coverage !== "full"; page++) {
        const txs = await rows(networkId, "txlist", owner, HISTORY_PAGE, page);
        sent.push(...candidatesFrom(txs, owner));
        coverage = txs.length < HISTORY_PAGE ? "full" : "recent";
      }
    } catch { if (!sent.length) coverage = "known-apps"; } // the known-app check below still runs, and the result says it's partial
  }
  const tokens = [...listed.values()];
  const balances = new Map((await readMany(networkId, tokens.map((t) => read("balanceOf", t.address, owner)))).map((h, i) => [tokens[i].address, toBig(h) ?? 0n]));
  const held = tokens.filter((t) => balances.get(t.address)! > 0n && t.address !== net.nativeAlias).map((t) => t.address);
  const apps = ADDRESS_LABELS.filter((l) => !NOT_SPENDERS.test(l.label) && (l.chains === "*" || l.chains.includes(net.chainId))).map((l) => l.address);
  // Permit2 keeps its own list of who may spend, so apps behind it have to be asked about separately.
  const permitTokens = new Set([...held, ...sent.filter((c) => c.spender === PERMIT2).map((c) => c.token)]);
  const all: Candidate[] = [
    ...sent, ...held.flatMap((token) => apps.map((spender): Candidate => ({ token, spender, kind: "erc20" }))),
    ...[...permitTokens].flatMap((token) => apps.filter((a) => a !== PERMIT2).map((spender): Candidate => ({ token, spender, kind: "permit2" }))),
  ];
  const unique = [...new Map(all.map((c) => [`${c.kind}:${c.token}:${c.spender}`, c])).values()];
  const results = await readMany(networkId, unique.map((c): Read => (c.kind === "nft" ? read("isApprovedForAll", c.token, owner, c.spender) : c.kind === "permit2" ? permit2Read(PERMIT2, owner, c.token, c.spender) : read("allowance", c.token, owner, c.spender))));
  const now = Date.now() / 1000;
  const approvals = unique.flatMap((c, i): LiveApproval[] => {
    const h = results[i];
    if (!h) return [];
    let raw: bigint;
    if (c.kind === "permit2") { const [amount, expires] = permit2Result(h); raw = Number(expires) > now ? amount : 0n; } else raw = toBig(h)!;
    if (raw === 0n) return [];
    const token = listed.get(c.token), unlimited = c.kind === "nft" || raw >= 1n << 95n, balance = balances.get(c.token);
    return [{
      chain: net.name, token: token?.symbol ?? (c.kind === "nft" ? `NFT collection ${short(c.token)}` : `unlisted token ${short(c.token)}`), contract: c.token,
      spender: c.spender, spenderLabel: labelFor(c.spender, net.chainId), unlimited, nft: c.kind === "nft", via: c.kind === "permit2" ? "Permit2" : "token",
      amount: c.kind === "nft" ? "every NFT in the collection" : unlimited ? "unlimited" : token ? `${formatTokenAmount(raw, token.decimals)} ${token.symbol}` : "a limited amount",
      exposed: token && balance !== undefined ? { raw: raw < balance ? raw : balance, decimals: token.decimals, priceId: `${net.priceChain}:${token.address}` } : null,
    }];
  });
  return { approvals, coverage };
}
