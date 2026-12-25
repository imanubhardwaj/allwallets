// Turns whatever a wallet or dapp shows you (an EIP-1193 request, a transaction object, EIP-712 JSON) into one shape.
import { NETWORKS, isAddress } from "./networks.ts";

export interface TypedData {
  domain: Record<string, unknown>;
  primaryType: string;
  types: Record<string, { name: string; type: string }[]>;
  message: Record<string, unknown>;
}
export type WalletRequest =
  | { kind: "transaction"; from: string | null; chainId: number | null; calls: { to: string | null; value: bigint; data: string }[]; delegatesAccount: boolean }
  | { kind: "typed-data"; account: string | null; chainId: number | null; typed: TypedData }
  | { kind: "message"; account: string | null; chainId: null; text: string | null; hash: string | null };

export class RequestError extends Error {}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Like JSON.parse, but integers too big for a JS number stay exact (as strings). */
export function parseJson(text: string): unknown {
  const reviver = (_k: string, v: unknown, ctx?: { source?: string }) =>
    typeof v === "number" && !Number.isSafeInteger(v) && ctx?.source && /^-?\d+$/.test(ctx.source) ? ctx.source : v;
  try { return JSON.parse(text, reviver as (k: string, v: unknown) => unknown); } catch { throw new RequestError("That isn't valid JSON. Paste the full request, including the outer braces."); }
}

export function toInt(v: unknown, field: string): bigint {
  if (typeof v === "bigint") return v;
  if ((typeof v === "string" && /^(0x[0-9a-fA-F]+|\d+)$/.test(v.trim())) || (typeof v === "number" && Number.isSafeInteger(v) && v >= 0)) return BigInt(typeof v === "string" ? v.trim() : v);
  throw new RequestError(`\`${field}\` must be a whole number.`);
}
const optionalInt = (v: unknown, field: string) => (v == null || v === "" || v === "0x" ? 0n : toInt(v, field));
const chain = (v: unknown) => (v == null || v === "" ? null : Number(toInt(v, "chainId")));

export function toAddress(v: unknown, field: string): string {
  if (typeof v !== "string" || !isAddress(v)) throw new RequestError(`\`${field}\` must be a 0x address.`);
  return v.toLowerCase();
}

function toCall(o: Obj): { to: string | null; value: bigint; data: string } {
  if (o.data != null && o.input != null && String(o.data).toLowerCase() !== String(o.input).toLowerCase()) throw new RequestError("`data` and `input` disagree, so it's unclear what would be signed. Don't sign this.");
  const data = String(o.data ?? o.input ?? "0x").toLowerCase();
  if (!/^0x([0-9a-f]{2})*$/.test(data)) throw new RequestError("`data` must be 0x-prefixed hex.");
  const to = o.to == null || o.to === "" ? null : toAddress(o.to, "to");
  if (!to && data === "0x") throw new RequestError("The transaction has no `to` address and no `data`.");
  return { to, value: optionalInt(o.value, "value"), data };
}

function toTransaction(o: Obj, calls: Obj[]): WalletRequest {
  if (!calls.length) throw new RequestError("The request contains no calls.");
  if (calls.length > 20) throw new RequestError("Batches of more than 20 calls aren't supported.");
  return {
    kind: "transaction", from: o.from == null ? null : toAddress(o.from, "from"), chainId: chain(o.chainId), calls: calls.map(toCall),
    delegatesAccount: Array.isArray(o.authorizationList) && o.authorizationList.length > 0,
  };
}

function toTyped(v: unknown, account: string | null): WalletRequest {
  const o = typeof v === "string" ? parseJson(v) : v;
  if (!isObj(o) || typeof o.primaryType !== "string" || !isObj(o.message) || !isObj(o.types)) throw new RequestError("Typed data needs `types`, `primaryType`, `domain` and `message`.");
  const domain = isObj(o.domain) ? o.domain : {};
  return { kind: "typed-data", account, chainId: chain(domain.chainId), typed: { domain, primaryType: o.primaryType, types: o.types as TypedData["types"], message: o.message } };
}

function toMessage(v: unknown, account: string | null, blind: boolean): WalletRequest {
  const s = String(v ?? "");
  if (blind || /^0x[0-9a-fA-F]{64}$/.test(s)) return { kind: "message", account, chainId: null, text: null, hash: s };
  if (!/^0x([0-9a-fA-F]{2})*$/.test(s)) return { kind: "message", account, chainId: null, text: s, hash: null };
  try { return { kind: "message", account, chainId: null, text: new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(s.slice(2), "hex")), hash: null }; }
  catch { return { kind: "message", account, chainId: null, text: null, hash: s }; }
}

export function parseRequest(input: unknown): WalletRequest {
  const o = typeof input === "string" ? parseJson(input) : input;
  if (!isObj(o)) throw new RequestError("Paste a wallet request, a transaction object or EIP-712 typed data.");
  if (typeof o.method === "string") {
    const params = Array.isArray(o.params) ? o.params : [];
    const account = (v: unknown) => (typeof v === "string" && isAddress(v) ? v.toLowerCase() : null);
    switch (o.method) {
      case "eth_sendTransaction": case "eth_signTransaction": case "eth_call": case "eth_estimateGas":
        if (!isObj(params[0])) throw new RequestError("The request has no transaction in `params`.");
        return toTransaction({ chainId: o.chainId, ...params[0] }, [params[0]]);
      case "wallet_sendCalls": {
        const p = params[0];
        if (!isObj(p) || !Array.isArray(p.calls) || !p.calls.every(isObj)) throw new RequestError("The request has no `calls`.");
        return toTransaction({ chainId: o.chainId, ...p }, p.calls);
      }
      case "eth_signTypedData": case "eth_signTypedData_v3": case "eth_signTypedData_v4":
        // The order of the two params has varied between wallets.
        return account(params[0]) ? toTyped(params[1], account(params[0])) : toTyped(params[0], account(params[1]));
      case "personal_sign": return toMessage(params[0], account(params[1]), false);
      case "eth_sign": return toMessage(params[1], account(params[0]), true);
      default: throw new RequestError(`\`${o.method}\` isn't a signing request this tool understands.`);
    }
  }
  if ("primaryType" in o) return toTyped(o, null);
  if (Array.isArray(o.calls) && o.calls.every(isObj)) return toTransaction(o, o.calls);
  if ("to" in o || "data" in o || "input" in o) return toTransaction(o, [o]);
  throw new RequestError("Couldn't find a transaction, typed data or message in that.");
}

export const networkForChain = (chainId: number) => Object.values(NETWORKS).find((n) => n.chainId === chainId)?.id ?? null;
