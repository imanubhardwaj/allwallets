// Pure transaction decoder + classifier. No I/O: give it raw chain data, get a structured
// explanation back. Every number comes from decoded logs / tx fields, never from a model.

import { decodeAbiParameters, formatUnits } from "viem";
import { CANONICAL_TOKENS, SELECTORS, WRAPPED_NATIVE, labelFor } from "./known.ts";
import { NETWORKS, short } from "./networks.ts";

// ---------- input ----------
export interface RawLog { address: string; topics: string[]; data: string; logIndex: number }

export interface RawTx {
  network: string;
  hash: string;
  from: string;
  to: string | null;
  value: bigint;
  input: string;
  status: "success" | "reverted";
  blockNumber: bigint;
  timestamp: number | null;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  /** L1 data fee on OP-stack chains (Base/Optimism), already in wei. */
  l1Fee?: bigint | null;
  contractAddress?: string | null;
  logs: RawLog[];
  revertReason?: string | null;
  /** Change in the sender's native balance across the block, if it could be read. */
  senderNativeDelta?: bigint | null;
  /** True if the sender sent other transactions in the same block (makes the delta unreliable). */
  senderHasOtherTxInBlock?: boolean;
  /** Every native transfer, when a simulation reports them. Replaces `value` and the balance-delta inference. */
  nativeTransfers?: { from: string; to: string; value: bigint }[];
}
export type TokenMeta = Record<string, { symbol: string; decimals: number; decimalsUnknown?: boolean }>;

// ---------- output ----------
export interface Asset {
  kind: "native" | "erc20" | "erc721" | "erc1155";
  address: string | null;
  symbol: string;
  decimals: number;
  tokenId?: string;
}
export interface Flow {
  direction: "in" | "out";
  asset: Asset;
  amount: string; // raw integer as string
  formatted: string;
  counterparties: { address: string; label: string | null }[];
  inferred?: boolean;
}
export interface Approval {
  kind: "erc20" | "nft-all" | "nft-single";
  token: { address: string; symbol: string };
  spender: { address: string; label: string | null };
  amount: "unlimited" | "revoked" | string;
  formatted: string;
}
export interface Explanation {
  network: string;
  hash: string;
  status: "success" | "reverted";
  kind: "swap" | "transfer-out" | "transfer-in" | "approval" | "mint" | "nft-purchase" | "deploy" | "contract-call" | "failed" | "wrap" | "unwrap";
  headline: string;
  perspective: string;
  timestamp: string | null;
  block: string;
  method: { selector: string; name: string | null } | null;
  to: { address: string; label: string | null } | null;
  flows: Flow[];
  approvals: Approval[];
  fee: { amount: string; formatted: string; symbol: string; includesL1Fee: boolean };
  warnings: string[];
  revertReason: string | null;
  confidence: "high" | "medium";
  explorerUrl: string;
}

// ---------- constants ----------
const T_TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const T_APPROVAL = "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const T_APPROVAL_ALL = "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
// Permit2 keeps its own allowances, so they never appear as ERC-20 Approval events.
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const T_PERMIT2_APPROVAL = "0xda9fa7c1b00402c17d0161b249b1ab8bbec047c5a52207b9c112deffd817036b";
const T_PERMIT2_PERMIT = "0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec";
const UNLIMITED_PERMIT2 = 1n << 159n;
const T_1155_SINGLE = "0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62";
const T_1155_BATCH = "0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb";
const T_WETH_DEPOSIT = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const T_WETH_WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
const ZERO = "0x0000000000000000000000000000000000000000";
const UNLIMITED_FLOOR = 1n << 255n;

const addrFromTopic = (t: string) => ("0x" + t.slice(26)).toLowerCase();
const word = (data: string, i: number) => BigInt("0x" + (data.slice(2).slice(i * 64, i * 64 + 64) || "0"));
const lc = (s: string) => s.toLowerCase();

// ---------- formatting ----------
export function formatTokenAmount(amount: bigint, decimals: number, maxDp = 6): string {
  const s = formatUnits(amount, decimals);
  const [whole, frac = ""] = s.split(".");
  const w = BigInt(whole).toLocaleString("en-US");
  if (!frac) return w;
  let f = frac.slice(0, maxDp).replace(/0+$/, "");
  if (!f && amount > 0n && BigInt(whole) === 0n) return "<0.000001";
  return f ? `${w}.${f}` : w;
}

const assetKey = (a: Asset) => `${a.kind}:${a.address ?? "native"}:${a.tokenId ?? ""}`;
const describe = (f: Flow) =>
  f.asset.kind === "erc721" || f.asset.kind === "erc1155"
    ? `${f.asset.kind === "erc1155" ? `${f.formatted}× ` : ""}${f.asset.symbol} #${shortId(f.asset.tokenId!)}`
    : `${f.formatted} ${f.asset.symbol}`;
const shortId = (id: string) => (id.length > 10 ? `${id.slice(0, 5)}…${id.slice(-3)}` : id);
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.length === 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** True if a token uses a well-known symbol without being that token's official contract. */
export function isLookalike(chainId: number, address: string, symbol: string): boolean {
  const real = CANONICAL_TOKENS[chainId]?.[symbol.toUpperCase()];
  return real !== undefined && real !== lc(address);
}

// ---------- core ----------
export function explain(raw: RawTx, meta: TokenMeta, perspectiveIn?: string): Explanation {
  const net = NETWORKS[raw.network];
  if (!net) throw new Error(`Unknown network ${raw.network}`);
  const chainId = net.chainId;
  const P = lc(perspectiveIn ?? raw.from);
  const isSender = P === lc(raw.from);
  const lbl = (a: string) => labelFor(a, chainId);
  const party = (a: string) => ({ address: a, label: lbl(a) });
  const who = isSender ? short(P) : short(P);
  const warnings: string[] = [];
  let confidence: "high" | "medium" = "high";

  const tokenAsset = (address: string, kind: Asset["kind"], tokenId?: string): Asset => {
    const m = meta[lc(address)];
    return { kind, address: lc(address), symbol: m?.symbol ?? short(address), decimals: kind === "erc20" ? (m?.decimals ?? 18) : 0, tokenId };
  };
  const nativeAsset: Asset = { kind: "native", address: null, symbol: net.nativeSymbol, decimals: 18 };

  // 1. gather movements involving the perspective address
  const flows = new Map<string, Flow>();
  const addFlow = (dir: "in" | "out", asset: Asset, amount: bigint, counterparty: string | null, inferred = false) => {
    if (amount === 0n) return;
    const k = `${dir}|${assetKey(asset)}`;
    const cur = flows.get(k);
    const cp = counterparty && counterparty !== P ? [party(counterparty)] : [];
    if (cur) {
      const total = BigInt(cur.amount) + amount;
      cur.amount = total.toString();
      cur.formatted = formatTokenAmount(total, asset.decimals);
      for (const c of cp) if (!cur.counterparties.some((x) => x.address === c.address)) cur.counterparties.push(c);
    } else {
      flows.set(k, { direction: dir, asset, amount: amount.toString(), formatted: asset.kind === "erc721" ? "1" : formatTokenAmount(amount, asset.decimals), counterparties: cp, inferred: inferred || undefined });
    }
  };

  const approvals: Approval[] = [];
  const wrapped = WRAPPED_NATIVE[chainId];
  let wrapEvents = 0, unwrapEvents = 0;
  // WETH9 reports wrapping only as Deposit/Withdrawal; others (e.g. Arbitrum's) also emit a mint/burn Transfer.
  const wrappedMintsAreTransfers = raw.logs.some((l) => lc(l.address) === wrapped && l.topics[0] === T_TRANSFER && l.topics.length === 3 && (addrFromTopic(l.topics[1]) === ZERO || addrFromTopic(l.topics[2]) === ZERO));

  if (raw.status === "success") {
    for (const log of raw.logs) {
      const t0 = log.topics[0];
      const emitter = lc(log.address);
      try {
        if (t0 === T_TRANSFER && log.topics.length === 3) {
          const [from, to, v] = [addrFromTopic(log.topics[1]), addrFromTopic(log.topics[2]), word(log.data, 0)];
          const a = tokenAsset(emitter, "erc20");
          if (from === P) addFlow("out", a, v, to);
          if (to === P) addFlow("in", a, v, from);
        } else if (t0 === T_TRANSFER && log.topics.length === 4) {
          const [from, to, id] = [addrFromTopic(log.topics[1]), addrFromTopic(log.topics[2]), BigInt(log.topics[3]).toString()];
          const a = tokenAsset(emitter, "erc721", id);
          if (from === P) addFlow("out", a, 1n, to);
          if (to === P) addFlow("in", a, 1n, from);
        } else if (t0 === T_1155_SINGLE) {
          const [from, to] = [addrFromTopic(log.topics[2]), addrFromTopic(log.topics[3])];
          const [id, v] = [word(log.data, 0).toString(), word(log.data, 1)];
          const a = tokenAsset(emitter, "erc1155", id);
          if (from === P) addFlow("out", a, v, to);
          if (to === P) addFlow("in", a, v, from);
        } else if (t0 === T_1155_BATCH) {
          const [from, to] = [addrFromTopic(log.topics[2]), addrFromTopic(log.topics[3])];
          const [ids, vals] = decodeAbiParameters([{ type: "uint256[]" }, { type: "uint256[]" }], log.data as `0x${string}`);
          ids.forEach((id, i) => {
            const a = tokenAsset(emitter, "erc1155", id.toString());
            if (from === P) addFlow("out", a, vals[i], to);
            if (to === P) addFlow("in", a, vals[i], from);
          });
        } else if (emitter === PERMIT2 && (t0 === T_PERMIT2_APPROVAL || t0 === T_PERMIT2_PERMIT) && addrFromTopic(log.topics[1]) === P) {
          const token = addrFromTopic(log.topics[2]);
          const v = word(log.data, 0);
          const m = meta[token];
          const amount = v === 0n ? "revoked" : v >= UNLIMITED_PERMIT2 ? "unlimited" : v.toString();
          approvals.push({
            kind: "erc20", token: { address: token, symbol: m?.symbol ?? short(token) },
            spender: party(addrFromTopic(log.topics[3])), amount,
            formatted: v === 0n || amount === "unlimited" ? amount : `${formatTokenAmount(v, m?.decimals ?? 18)} ${m?.symbol ?? ""}`.trim(),
          });
        } else if (t0 === T_APPROVAL && log.topics.length === 3 && addrFromTopic(log.topics[1]) === P) {
          const v = word(log.data, 0);
          const m = meta[emitter];
          const amount = v === 0n ? "revoked" : v >= UNLIMITED_FLOOR ? "unlimited" : v.toString();
          approvals.push({
            kind: "erc20", token: { address: emitter, symbol: m?.symbol ?? short(emitter) },
            spender: party(addrFromTopic(log.topics[2])), amount,
            formatted: amount === "revoked" ? "revoked" : amount === "unlimited" ? "unlimited" : `${formatTokenAmount(v, m?.decimals ?? 18)} ${m?.symbol ?? ""}`.trim(),
          });
        } else if (t0 === T_APPROVAL && log.topics.length === 4 && addrFromTopic(log.topics[1]) === P) {
          const to = addrFromTopic(log.topics[2]);
          approvals.push({
            kind: "nft-single", token: { address: emitter, symbol: meta[emitter]?.symbol ?? short(emitter) },
            spender: party(to), amount: to === ZERO ? "revoked" : "1", formatted: to === ZERO ? "revoked" : `NFT #${shortId(BigInt(log.topics[3]).toString())}`,
          });
        } else if (t0 === T_APPROVAL_ALL && addrFromTopic(log.topics[1]) === P) {
          const on = word(log.data, 0) !== 0n;
          approvals.push({
            kind: "nft-all", token: { address: emitter, symbol: meta[emitter]?.symbol ?? short(emitter) },
            spender: party(addrFromTopic(log.topics[2])), amount: on ? "unlimited" : "revoked", formatted: on ? "all NFTs in collection" : "revoked",
          });
        } else if (wrapped && emitter === wrapped && t0 === T_WETH_DEPOSIT && addrFromTopic(log.topics[1]) === P) {
          wrapEvents++;
          if (!wrappedMintsAreTransfers) addFlow("in", tokenAsset(emitter, "erc20"), word(log.data, 0), emitter);
        } else if (wrapped && emitter === wrapped && t0 === T_WETH_WITHDRAWAL && addrFromTopic(log.topics[1]) === P) {
          unwrapEvents++;
          if (!wrappedMintsAreTransfers) addFlow("out", tokenAsset(emitter, "erc20"), word(log.data, 0), emitter);
        }
      } catch {
        confidence = "medium"; // malformed/unexpected log shape; skip it rather than guess
      }
    }
  }

  // 2. native value: certain part (tx.value) + inferred internal receipts (balance delta)
  const fee = raw.gasUsed * raw.effectiveGasPrice + (raw.l1Fee ?? 0n);
  if (raw.status === "success" && raw.nativeTransfers) {
    for (const t of raw.nativeTransfers) {
      if (lc(t.from) === lc(t.to)) continue;
      if (lc(t.from) === P) addFlow("out", nativeAsset, t.value, lc(t.to));
      if (lc(t.to) === P) addFlow("in", nativeAsset, t.value, lc(t.from));
    }
  } else if (raw.status === "success") {
    if (isSender && raw.value > 0n) addFlow("out", nativeAsset, raw.value, raw.to);
    if (!isSender && raw.to && lc(raw.to) === P && raw.value > 0n) addFlow("in", nativeAsset, raw.value, raw.from);
    if (isSender && raw.senderNativeDelta != null && !raw.senderHasOtherTxInBlock) {
      // delta = received - value - fee  =>  received = delta + value + fee
      const received = raw.senderNativeDelta + raw.value + fee;
      if (received > 0n) addFlow("in", nativeAsset, received, null, true);
    } else if (isSender && raw.logs.some((l) => l.topics[0] === T_WETH_WITHDRAWAL)) {
      confidence = "medium"; // native proceeds likely exist but we can't see internal transfers
    }
  }

  const all = [...flows.values()];
  const outs = all.filter((f) => f.direction === "out");
  const ins = all.filter((f) => f.direction === "in");
  const fungible = (f: Flow) => f.asset.kind === "native" || f.asset.kind === "erc20";
  const nft = (f: Flow) => !fungible(f);

  // 3. method / target
  const selector = raw.input.length >= 10 ? raw.input.slice(0, 10).toLowerCase() : null;
  const method = selector ? { selector, name: SELECTORS[selector] ?? null } : raw.input === "0x" ? null : null;
  const to = raw.to ? party(raw.to) : null;
  const venue = to?.label ?? (raw.to ? `contract ${short(raw.to)}` : "a new contract");

  // 4. classify + headline
  let kind: Explanation["kind"];
  let headline: string;
  const fees = `${formatTokenAmount(fee, 18)} ${net.nativeSymbol}`;

  if (raw.status === "reverted") {
    kind = "failed";
    headline = `Failed transaction${raw.revertReason ? `: ${raw.revertReason}` : " (the contract returned no error message)"}. Nothing moved, but ${who} still paid ${fees} in fees.`;
  } else if (!raw.to) {
    kind = "deploy";
    headline = `${who} deployed a new contract${raw.contractAddress ? ` at ${short(raw.contractAddress)}` : ""}.`;
  } else if (wrapEvents && !unwrapEvents && ins.some((f) => f.asset.address === wrapped)) {
    kind = "wrap";
    headline = `${who} wrapped ${describe(outs.find((f) => f.asset.kind === "native") ?? ins[0])} into ${net.nativeSymbol === "ETH" ? "WETH" : "wrapped " + net.nativeSymbol}.`;
  } else if (unwrapEvents && !wrapEvents && outs.some((f) => f.asset.address === wrapped)) {
    kind = "unwrap";
    headline = `${who} unwrapped ${describe(outs.find((f) => f.asset.address === wrapped)!)} back to ${net.nativeSymbol}.`;
  } else if (outs.some(fungible) && ins.some(fungible) && !outs.some(nft) && !ins.some(nft)) {
    kind = "swap";
    headline = `${who} swapped ${list(outs.map(describe))} for ${list(ins.map(describe))} via ${venue}.`;
  } else if (outs.some(fungible) && ins.some(nft)) {
    kind = "nft-purchase";
    headline = `${who} paid ${list(outs.filter(fungible).map(describe))} and received ${list(ins.filter(nft).map(describe))}.`;
  } else if (ins.some(nft) && outs.length === 0 && ins.every((f) => f.counterparties.some((c) => c.address === ZERO))) {
    kind = "mint";
    headline = `${who} minted ${list(ins.map(describe))}${fee > 0n ? "" : ""}.`;
  } else if (outs.length && ins.length === 0) {
    kind = "transfer-out";
    const dest = [...new Set(outs.flatMap((f) => f.counterparties.map((c) => c.label ?? short(c.address))))];
    headline = `${who} sent ${list(outs.map(describe))}${dest.length ? ` to ${list(dest)}` : ""}.`;
  } else if (ins.length && outs.length === 0 && approvals.length === 0) {
    kind = "transfer-in";
    const src = [...new Set(ins.flatMap((f) => f.counterparties.map((c) => c.label ?? short(c.address))))];
    headline = `${who} received ${list(ins.map(describe))}${src.length ? ` from ${list(src)}` : ""}.`;
  } else if (approvals.length && all.length === 0) {
    kind = "approval";
    const a = approvals[0];
    const sp = a.spender.label ?? short(a.spender.address);
    headline = a.amount === "revoked"
      ? `${who} revoked ${sp}'s permission to spend ${a.token.symbol}.`
      : a.kind === "nft-all"
        ? `${who} allowed ${sp} to move ALL of their ${a.token.symbol} NFTs.`
        : `${who} allowed ${sp} to spend ${a.amount === "unlimited" ? `an unlimited amount of ${a.token.symbol}` : a.formatted}.`;
  } else {
    kind = "contract-call";
    const what = method?.name ? `called ${method.name} on ${venue}` : `interacted with ${venue}`;
    headline = !isSender && !all.length
      ? `${who} did not send this transaction (${short(raw.from)} ${what}) and no tokens moved to or from ${who}.`
      : all.length
      ? `${who} ${what}. ${outs.length ? `Sent ${list(outs.map(describe))}. ` : ""}${ins.length ? `Received ${list(ins.map(describe))}.` : ""}`.trim()
      : `${who} ${what}. No tokens moved to or from this wallet.`;
    confidence = "medium";
  }

  // 5. warnings
  for (const a of approvals) {
    const sp = a.spender.label ?? short(a.spender.address);
    if (a.amount === "unlimited") warnings.push(a.kind === "nft-all" ? `Gives ${sp} control over every NFT in ${a.token.symbol}. Revoke it if you no longer use ${sp}.` : `Unlimited ${a.token.symbol} approval to ${sp}: it can spend your whole balance until revoked.`);
    if (a.amount !== "revoked" && !a.spender.label) warnings.push(`Approval granted to an unrecognised contract (${short(a.spender.address)}).`);
  }
  // Symbols are chosen by the token's deployer: flag tokens posing as a well-known one.
  const seen = new Set<string>();
  const check = (addr: string | null, symbol: string) => {
    if (!addr || seen.has(addr)) return;
    seen.add(addr);
    if (isLookalike(chainId, addr, symbol)) warnings.push(`A token on this transaction calls itself ${symbol} but is not the official ${symbol.toUpperCase()} contract (${short(addr)}). Possible lookalike.`);
  };
  for (const f of all) if (f.asset.kind === "erc20") check(f.asset.address, f.asset.symbol);
  for (const a of approvals) if (a.kind === "erc20") check(a.token.address, a.token.symbol);
  if (all.some((f) => f.inferred)) warnings.push(`${net.nativeSymbol} received via internal transfers is inferred from the sender's balance change, not read from a log.`);
  if (raw.status === "success" && P !== lc(raw.from) && !all.length && !approvals.length) warnings.push("This address isn't directly involved in any token movement in this transaction.");
  if (raw.status === "success" && raw.logs.length === 0 && raw.value === 0n && raw.to && raw.input.length > 2) warnings.push("The call emitted no events, so the effect can't be read from logs.");

  return {
    network: raw.network, hash: raw.hash, status: raw.status, kind, headline,
    perspective: P,
    timestamp: raw.timestamp ? new Date(raw.timestamp * 1000).toISOString() : null,
    block: raw.blockNumber.toString(),
    method, to, flows: all, approvals,
    fee: { amount: fee.toString(), formatted: formatTokenAmount(fee, 18, 8), symbol: net.nativeSymbol, includesL1Fee: raw.l1Fee != null },
    warnings, revertReason: raw.revertReason ?? null, confidence,
    explorerUrl: `${net.explorer}/tx/${raw.hash}`,
  };
}
