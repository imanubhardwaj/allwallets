// Pure "what am I signing?" logic. Facts come from a simulation or the typed data itself; no I/O here.
import { explain, formatTokenAmount, isLookalike, type Approval, type Flow, type TokenMeta } from "./explain.ts";
import { SELECTORS, labelFor } from "./known.ts";
import { NETWORKS, isAddress, short } from "./networks.ts";
import { RequestError, toAddress, toInt, type TypedData, type WalletRequest } from "./request.ts";
import type { AddressKind, Simulation } from "./rpc.ts";

export interface Risk { level: "danger" | "caution"; text: string }
export interface Preview {
  type: "transaction" | "signature" | "message";
  network: string | null;
  headline: string;
  verdict: "danger" | "caution" | "no-red-flags";
  risks: Risk[];
  flows: Flow[];
  approvals: Approval[];
  fee: { formatted: string; symbol: string; excludesL1Fee: boolean } | null;
  details: { label: string; value: string }[];
  notes: string[];
}

const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const UNLIMITED = 1n << 150n; // far beyond any real supply; covers uint160 and uint256 "max" amounts
const DIRECT_TRANSFERS = new Set(["0xa9059cbb", "0x23b872dd", "0x42842e0e", "0xb88d4fde"]);

const list = (xs: string[]) => (xs.length <= 2 ? xs.join(" and ") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const verdictOf = (risks: Risk[]): Preview["verdict"] => (risks.some((r) => r.level === "danger") ? "danger" : risks.length ? "caution" : "no-red-flags");
const describe = (f: Flow) => {
  if (f.asset.kind === "native" || f.asset.kind === "erc20") return `${f.formatted} ${f.asset.symbol}`;
  const id = f.asset.tokenId!;
  return `${f.asset.kind === "erc1155" ? `${f.formatted}× ` : ""}${f.asset.symbol} #${id.length > 10 ? `${id.slice(0, 5)}…${id.slice(-3)}` : id}`;
};

function approvalRisks(a: Approval, kind: AddressKind | undefined): Risk[] {
  if (a.amount === "revoked") return [];
  const who = a.spender.label ?? short(a.spender.address);
  const what = a.kind === "nft-all" ? `every ${a.token.symbol} NFT you own` : a.amount === "unlimited" ? `all your ${a.token.symbol}, now and later` : a.formatted;
  if (kind === "wallet") return [{ level: "danger", text: `${who} is a personal wallet, not an app. It could take ${what}. Real apps almost never ask for this.` }];
  if (a.amount === "unlimited") return [{ level: a.spender.label ? "caution" : "danger", text: `${who} could take ${what}, until you revoke it.${a.spender.label ? "" : " This tool doesn't recognise that contract."}` }];
  return a.spender.label ? [] : [{ level: "caution", text: `${who} could take ${what}. This tool doesn't recognise that contract.` }];
}

function tokenRisks(chainId: number, tokens: { address: string; symbol: string }[], meta: TokenMeta): Risk[] {
  const risks: Risk[] = [];
  for (const t of new Map(tokens.map((x) => [x.address, x])).values()) {
    if (isLookalike(chainId, t.address, t.symbol)) risks.push({ level: "danger", text: `A token here calls itself ${t.symbol} but isn't the official ${t.symbol.toUpperCase()} contract (${short(t.address)}).` });
    if (!meta[t.address] || meta[t.address].decimalsUnknown) risks.push({ level: "caution", text: `Couldn't read the decimals for token ${short(t.address)}, so the amount shown may be wrong.` });
  }
  return risks;
}

// ---------- transactions ----------
export function previewTransaction(network: string, from: string, req: Extract<WalletRequest, { kind: "transaction" }>, sim: Simulation, meta: TokenMeta, kinds: Record<string, AddressKind>): Preview {
  const net = NETWORKS[network];
  const [first] = req.calls;
  const e = explain({
    network, hash: "", from, to: first.to, value: 0n, input: first.data, status: sim.failure ? "reverted" : "success",
    blockNumber: sim.block, timestamp: null, gasUsed: sim.gasUsed, effectiveGasPrice: sim.gasPrice ?? 0n, logs: sim.logs, nativeTransfers: sim.nativeTransfers,
  }, meta, from);
  const outs = e.flows.filter((f) => f.direction === "out");
  const ins = e.flows.filter((f) => f.direction === "in");
  const live = e.approvals.filter((a) => a.amount !== "revoked");
  const risks: Risk[] = [];

  if (req.delegatesAccount) risks.push({ level: "danger", text: "This hands control of your whole account to a contract (EIP-7702). Only accept it from your own wallet app." });
  if (sim.failure) risks.push({ level: "caution", text: `This will probably fail${req.calls.length > 1 ? ` at step ${sim.failure.index + 1}` : ""}${sim.failure.reason ? `: ${sim.failure.reason}` : ""}. You'd still pay the network fee. What it would do if it succeeded isn't shown.` });
  for (const a of live) risks.push(...approvalRisks(a, kinds[a.spender.address]));
  for (const c of req.calls) {
    if (c.to && c.data !== "0x" && kinds[c.to] === "wallet") {
      const name = SELECTORS[c.data.slice(0, 10)];
      risks.push({ level: c.value > 0n ? "danger" : "caution", text: `${short(c.to)} has no contract code, so ${name ? `"${name}"` : "the function it names"} does nothing${c.value > 0n ? `. This just sends your ${net.nativeSymbol} to a personal wallet` : ""}.` });
    }
  }
  const sendsToToken = req.calls.some((c) => c.data.startsWith("0xa9059cbb") && c.data.length >= 74 && `0x${c.data.slice(34, 74)}` === c.to);
  if (sendsToToken) risks.push({ level: "danger", text: "You're sending tokens to the token's own contract. They'd most likely be lost for good." });
  const direct = req.calls.every((c) => c.data === "0x" || DIRECT_TRANSFERS.has(c.data.slice(0, 10)));
  if (outs.length && !ins.length && !direct) risks.push({ level: outs.length > 1 ? "danger" : "caution", text: `${list(outs.map(describe))} would leave your wallet and nothing comes back in this transaction. That's normal for a deposit or payment, but not for a claim or a mint.` });
  risks.push(...tokenRisks(net.chainId, [
    ...e.flows.filter((f) => f.asset.kind === "erc20").map((f) => ({ address: f.asset.address!, symbol: f.asset.symbol })),
    ...live.filter((a) => a.kind === "erc20").map((a) => a.token),
  ], meta));

  const parts: string[] = [];
  if (outs.length) {
    const to = ins.length ? [] : [...new Set(outs.flatMap((f) => f.counterparties.map((c) => c.label ?? short(c.address))))];
    parts.push(`send ${list(outs.map(describe))}${to.length ? ` to ${list(to)}` : ""}`);
  }
  if (ins.length) parts.push(`receive ${list(ins.map(describe))}`);
  for (const a of e.approvals) {
    const who = a.spender.label ?? short(a.spender.address);
    parts.push(a.amount === "revoked" ? `stop ${who} spending your ${a.token.symbol}` : `let ${who} ${a.kind === "nft-all" ? `move all your ${a.token.symbol} NFTs` : a.amount === "unlimited" ? `spend unlimited ${a.token.symbol}` : `spend ${a.formatted}`}`);
  }
  const headline = sim.failure ? "This transaction will probably fail."
    : parts.length ? `You will ${list(parts)}.`
    : first.to ? "Nothing moves in or out of your wallet, and no permissions change that this tool can see." : "You will deploy a new contract.";
  if (!sim.failure && !parts.length && first.to && req.calls.some((c) => c.data !== "0x")) risks.push({ level: "caution", text: "This calls a contract with no visible effect on your tokens. It could still change settings, such as who owns something." });

  return {
    type: "transaction", network, headline, verdict: verdictOf(risks), risks, flows: e.flows, approvals: e.approvals,
    fee: sim.gasPrice == null ? null : { formatted: e.fee.formatted, symbol: e.fee.symbol, excludesL1Fee: network === "base" || network === "optimism" },
    details: req.calls.flatMap((c, i) => {
      const n = req.calls.length > 1 ? ` ${i + 1}` : "";
      return [
        { label: `Contract${n}`, value: c.to ? `${labelFor(c.to, net.chainId) ?? ""} ${c.to}`.trim() : "new contract" },
        { label: `Method${n}`, value: c.data === "0x" ? "plain transfer" : `${SELECTORS[c.data.slice(0, 10)] ?? "unknown"} (${c.data.slice(0, 10)})` },
      ];
    }),
    notes: sim.block === 0n ? [] : [`Simulated on ${net.name} at block ${sim.block}. The real result can differ if prices or balances change first, or if a contract is built to behave differently in simulations.`],
  };
}

// ---------- EIP-712 signatures ----------
interface Grant { token: string; amount: bigint; until: unknown }

/** Token addresses a typed-data request refers to, so their symbols can be looked up. */
export function typedDataTokens(t: TypedData): string[] {
  const out: unknown[] = [t.domain.verifyingContract];
  const visit = (v: unknown, depth: number) => {
    if (depth > 5 || typeof v !== "object" || v === null) return;
    for (const [k, x] of Object.entries(v)) { if (k === "token") out.push(x); else visit(x, depth + 1); }
  };
  visit(t.message, 0);
  return [...new Set(out.filter((x): x is string => typeof x === "string" && isAddress(x)).map((x) => x.toLowerCase()))].slice(0, 30);
}

/** Addresses that would gain spending power, so the caller can check whether they are contracts. */
export function typedDataSpenders(t: TypedData): string[] {
  return [t.message.spender, t.message.to].filter((x): x is string => typeof x === "string" && isAddress(x)).map((x) => x.toLowerCase());
}

const asObj = (v: unknown, field: string): Record<string, unknown> => {
  if (typeof v !== "object" || v === null) throw new RequestError(`\`${field}\` is missing from the typed data.`);
  return v as Record<string, unknown>;
};
const asList = (v: unknown, field: string) => { if (!Array.isArray(v)) throw new RequestError(`\`${field}\` must be a list.`); return v.map((x) => asObj(x, field)); };

function until(v: unknown): string {
  const n = toInt(v, "deadline");
  return n > 32503680000n ? "never" : new Date(Number(n) * 1000).toUTCString().replace("GMT", "UTC");
}

export function previewTypedData(network: string | null, account: string | null, t: TypedData, meta: TokenMeta, kinds: Record<string, AddressKind>): Preview {
  const chainId = network ? NETWORKS[network].chainId : 0;
  const m = t.message;
  const verifier = typeof t.domain.verifyingContract === "string" ? t.domain.verifyingContract.toLowerCase() : null;
  const name = (a: string) => labelFor(a, chainId) ?? short(a);
  const sym = (a: string) => meta[a]?.symbol ?? short(a);
  const amount = (token: string, v: bigint) => (meta[token] && !meta[token].decimalsUnknown ? `${formatTokenAmount(v, meta[token].decimals)} ${meta[token].symbol}` : `${v} raw units of ${sym(token)}`);
  const risks: Risk[] = [];
  const approvals: Approval[] = [];
  const details: Preview["details"] = [{ label: "Type", value: t.primaryType }];
  if (verifier) details.push({ label: "Contract", value: `${labelFor(verifier, chainId) ?? ""} ${verifier}`.trim() });
  let headline: string;

  const grant = (spender: string, grants: Grant[]) => {
    for (const g of grants) {
      const big = g.amount >= UNLIMITED;
      const a: Approval = {
        kind: "erc20", token: { address: g.token, symbol: sym(g.token) }, spender: { address: spender, label: labelFor(spender, chainId) },
        amount: g.amount === 0n ? "revoked" : big ? "unlimited" : g.amount.toString(), formatted: g.amount === 0n ? "revoked" : big ? "unlimited" : amount(g.token, g.amount),
      };
      approvals.push(a);
      risks.push(...approvalRisks(a, kinds[spender]));
      if (g.until != null) details.push({ label: `${sym(g.token)} permission ends`, value: until(g.until) });
    }
    risks.push(...tokenRisks(chainId, approvals.map((a) => a.token), meta));
    const live = approvals.filter((a) => a.amount !== "revoked");
    return live.length
      ? `Signing lets ${name(spender)} take ${list(live.map((a) => (a.amount === "unlimited" ? `unlimited ${a.token.symbol}` : a.formatted)))} from your wallet. It's free to sign, so your wallet may not warn you.`
      : `Signing removes ${name(spender)}'s permission to spend ${list(approvals.map((a) => a.token.symbol))}.`;
  };

  const declared = new Set((t.types[t.primaryType] ?? []).map((f) => f.name));
  if (!declared.size) risks.push({ level: "danger", text: `The request never defines its own type "${t.primaryType}", so what you'd sign may not match what is shown.` });
  const hidden = Object.keys(m).filter((k) => declared.size && !declared.has(k));
  if (hidden.length) risks.push({ level: "danger", text: `These fields are shown but wouldn't actually be signed: ${hidden.join(", ")}.` });

  const isPermit2 = /^Permit(Single|Batch|(Batch|BatchWitness|Witness)?TransferFrom)$/.test(t.primaryType);
  if (isPermit2 && verifier !== PERMIT2) risks.push({ level: "danger", text: "This looks like a Uniswap Permit2 request, but it's for a different contract." });

  switch (t.primaryType) {
    case "Permit": {
      if (!verifier) throw new RequestError("This Permit doesn't say which token it's for.");
      const dai = "allowed" in m; // DAI's older permit is all-or-nothing
      const allowed = m.allowed === true || m.allowed === "true" || m.allowed === 1;
      headline = grant(toAddress(m.spender, "spender"), [{ token: verifier, amount: dai ? (allowed ? 1n << 255n : 0n) : toInt(m.value, "value"), until: dai ? (toInt(m.expiry, "expiry") === 0n ? 1n << 60n : m.expiry) : null }]);
      if (!dai && m.deadline != null) details.push({ label: "Must be used before", value: until(m.deadline) });
      break;
    }
    case "PermitSingle": case "PermitBatch": {
      const items = t.primaryType === "PermitBatch" ? asList(m.details, "details") : [asObj(m.details, "details")];
      headline = grant(toAddress(m.spender, "spender"), items.map((d) => ({ token: toAddress(d.token, "token"), amount: toInt(d.amount, "amount"), until: d.expiration })));
      break;
    }
    case "PermitTransferFrom": case "PermitWitnessTransferFrom": case "PermitBatchTransferFrom": case "PermitBatchWitnessTransferFrom": {
      const items = t.primaryType.startsWith("PermitBatch") ? asList(m.permitted, "permitted") : [asObj(m.permitted, "permitted")];
      headline = grant(toAddress(m.spender, "spender"), items.map((d) => ({ token: toAddress(d.token, "token"), amount: toInt(d.amount, "amount"), until: m.deadline })));
      break;
    }
    case "TransferWithAuthorization": case "ReceiveWithAuthorization": {
      if (!verifier) throw new RequestError("This transfer doesn't say which token it's for.");
      const to = toAddress(m.to, "to");
      headline = `Signing sends ${amount(verifier, toInt(m.value, "value"))} to ${name(to)}. Whoever holds the signature can trigger it.`;
      if (!labelFor(to, chainId)) risks.push({ level: "caution", text: `Check that you know ${to}. This moves your money, even though it looks like a free signature.` });
      risks.push(...tokenRisks(chainId, [{ address: verifier, symbol: sym(verifier) }], meta));
      if (m.validBefore != null) details.push({ label: "Must be used before", value: until(m.validBefore) });
      break;
    }
    case "OrderComponents": {
      const offerer = toAddress(m.offerer, "offerer");
      const item = (o: Record<string, unknown>) => {
        const type = Number(toInt(o.itemType, "itemType"));
        const token = toAddress(o.token, "token");
        const [start, end] = [toInt(o.startAmount, "startAmount"), toInt(o.endAmount, "endAmount")];
        const least = start < end ? start : end;
        if (type === 0) return `${formatTokenAmount(least, 18)} ${network ? NETWORKS[network].nativeSymbol : "native coin"}`;
        if (type === 1) return amount(token, least);
        return type > 3 ? `any ${sym(token)} NFT` : `${sym(token)} #${toInt(o.identifierOrCriteria, "identifierOrCriteria")}`;
      };
      const give = asList(m.offer, "offer").map(item);
      const back = asList(m.consideration, "consideration").filter((c) => String(c.recipient).toLowerCase() === offerer && toInt(c.startAmount, "startAmount") > 0n && toInt(c.endAmount, "endAmount") > 0n).map(item);
      if (account && account !== offerer) risks.push({ level: "caution", text: `The order is for ${short(offerer)}, not the wallet you gave.` });
      headline = back.length ? `Signing offers ${list(give)} for at least ${list(back)}. Anyone can accept.` : `Signing gives away ${list(give)} for nothing.`;
      if (give.length && !back.length) risks.push({ level: "danger", text: "Your wallet gets nothing back from this order." });
      else risks.push({ level: "caution", text: `Check the price: you'd get at least ${list(back)}. Anyone can accept the order until it ends or you cancel it.` });
      if (m.endTime != null) details.push({ label: "Order ends", value: until(m.endTime) });
      break;
    }
    case "SafeTx": {
      const to = toAddress(m.to, "to");
      headline = `Signing approves a Safe multisig transaction to ${name(to)}.`;
      if (toInt(m.operation, "operation") === 1n) risks.push({ level: "danger", text: `It's a delegatecall: ${name(to)} would run with full control of the Safe.` });
      else risks.push({ level: "caution", text: "What the Safe transaction does isn't simulated here. Paste its `to`, `value` and `data` with the Safe as `from` to check." });
      break;
    }
    default:
      headline = `Signing "${t.primaryType}"${typeof t.domain.name === "string" ? ` for ${t.domain.name.slice(0, 60)}` : ""}. This tool can't say what that allows.`;
      risks.push({ level: "caution", text: "Unrecognised signature type. Some apps use these to move funds, so sign only if you trust the site and expected this." });
  }
  if (!network) risks.push({ level: "caution", text: "The network is missing or unsupported, so tokens and contracts couldn't be checked." });
  return { type: "signature", network, headline, verdict: verdictOf(risks), risks, flows: [], approvals, fee: null, details, notes: ["Read directly from the typed data. Your wallet should show the same contract, spender and amount."] };
}

// ---------- plain messages ----------
export function previewMessage(req: Extract<WalletRequest, { kind: "message" }>): Preview {
  const risks: Risk[] = [];
  if (req.hash) risks.push({ level: "danger", text: "This is raw data you can't read. It could authorise anything, including moving funds." });
  const domain = req.text?.match(/^(\S+) wants you to sign in with your Ethereum account:/)?.[1];
  if (domain) risks.push({ level: "caution", text: `This logs you in to ${domain}. Make sure that's the site in your address bar.` });
  return {
    type: "message", network: null, verdict: verdictOf(risks), risks, flows: [], approvals: [], fee: null,
    headline: req.hash ? "You'd be signing unreadable data." : domain ? `Signing logs you in to ${domain}.` : "Signing a text message. It can't move tokens by itself.",
    details: [{ label: req.hash ? "Data" : "Message", value: (req.hash ?? req.text ?? "").slice(0, 2000) }], notes: [],
  };
}
