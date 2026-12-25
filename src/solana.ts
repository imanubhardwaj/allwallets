import { formatTokenAmount } from "./evm/explain.ts";
import { SourceError, fetchJson, pool } from "./http-json.ts";
import { prices, type Price } from "./prices.ts";
import type { Activity, Holding } from "./types.ts";

const RPCS = () => (process.env.SOLANA_RPC_URL ? [process.env.SOLANA_RPC_URL] : ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"]);
const PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const WSOL = "So11111111111111111111111111111111111111112";
/** Anyone can name a token USDC. These are the real ones. */
const REAL: Record<string, string> = { USDC: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", USDT: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", SOL: WSOL, WSOL };
/** A lookup needs one request per 80 tokens. Wallets with more than this hold thousands of spam tokens. */
const MAX_TOKENS = 2000;

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let last: unknown;
  // The official node allows few history requests, and the other one refuses token lists. Each does what it's good at first.
  const urls = /^get(Signatures|Transaction)/.test(method) ? RPCS().toReversed() : RPCS();
  for (const url of urls) {
    try {
      const r = await fetchJson(url, { body: { jsonrpc: "2.0", id: 1, method, params }, attempts: 3 }) as { result?: T; error?: unknown };
      if (r.error || r.result === undefined) throw new SourceError(`${new URL(url).hostname} refused the request`);
      return r.result;
    } catch (e) { last = e; }
  }
  throw last;
}

export const solId = (mint: string) => (mint === WSOL ? "coingecko:solana" : `solana:${mint}`);
export function solSymbol(mint: string, price?: Price): string | null {
  if (mint === WSOL) return "SOL";
  const s = price?.symbol;
  return !s || (Object.hasOwn(REAL, s.toUpperCase()) && REAL[s.toUpperCase()] !== mint) ? null : s === s.toLowerCase() ? s.toUpperCase() : s;
}

interface TokenAccount { account: { data: { parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } } } } }
export async function solanaHoldings(owner: string): Promise<{ holdings: Holding[]; unlisted: number; skipped: number }> {
  const [balance, ...accounts] = await Promise.all([
    rpc<{ value: number }>("getBalance", [owner]),
    ...PROGRAMS.map((programId) => rpc<{ value: TokenAccount[] }>("getTokenAccountsByOwner", [owner, { programId }, { encoding: "jsonParsed" }])),
  ]);
  const totals = new Map<string, { raw: bigint; decimals: number }>();
  for (const { account } of accounts.flatMap((a) => a.value)) {
    const { mint, tokenAmount } = account.data.parsed.info;
    const raw = BigInt(tokenAmount.amount);
    if (raw > 0n) totals.set(mint, { raw: raw + (totals.get(mint)?.raw ?? 0n), decimals: tokenAmount.decimals });
  }
  const mints = [...totals.keys()].sort((a, b) => Number(Object.values(REAL).includes(b)) - Number(Object.values(REAL).includes(a)));
  const found = await prices(mints.slice(0, MAX_TOKENS).map(solId));
  const holdings: Holding[] = balance.value > 0 ? [{ chain: "Solana", symbol: "SOL", raw: BigInt(balance.value), decimals: 9, priceId: "coingecko:solana", contract: null }] : [];
  let unlisted = 0;
  for (const mint of mints.slice(0, MAX_TOKENS)) {
    const symbol = solSymbol(mint, found.get(solId(mint)));
    if (symbol) holdings.push({ chain: "Solana", symbol, ...totals.get(mint)!, priceId: solId(mint), contract: mint });
    else unlisted++;
  }
  return { holdings, unlisted, skipped: Math.max(0, mints.length - MAX_TOKENS) };
}

interface TokenBalance { mint: string; owner?: string; uiTokenAmount: { amount: string; decimals: number } }
export interface SolTx { blockTime: number | null; transaction: { signatures: string[]; message: { accountKeys: { pubkey: string }[] } }; meta: { err: unknown; fee: number; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokenBalance[]; postTokenBalances?: TokenBalance[] } }

/** What changed for one wallet: its balances before and after. */
export function solanaChanges(tx: SolTx, owner: string): { lamports: bigint; paidFee: boolean; involved: boolean; tokens: Map<string, { raw: bigint; decimals: number }> } {
  const at = tx.transaction.message.accountKeys.findIndex((k) => k.pubkey === owner);
  const paidFee = at === 0;
  const lamports = at < 0 ? 0n : BigInt(tx.meta.postBalances[at]) - BigInt(tx.meta.preBalances[at]) + (paidFee ? BigInt(tx.meta.fee) : 0n);
  const tokens = new Map<string, { raw: bigint; decimals: number }>();
  const add = (list: TokenBalance[] | undefined, sign: bigint) => { for (const b of list ?? []) if (b.owner === owner) tokens.set(b.mint, { raw: (tokens.get(b.mint)?.raw ?? 0n) + sign * BigInt(b.uiTokenAmount.amount), decimals: b.uiTokenAmount.decimals }); };
  add(tx.meta.preTokenBalances, -1n); add(tx.meta.postTokenBalances, 1n);
  for (const [mint, t] of tokens) if (t.raw === 0n) tokens.delete(mint);
  return { lamports, paidFee, involved: at >= 0 || tokens.size > 0, tokens };
}

const abs = (n: bigint) => (n < 0n ? -n : n);
async function describe(tx: SolTx, owner: string): Promise<{ activity: Activity; involved: boolean }> {
  const change = solanaChanges(tx, owner);
  const found = await prices([...change.tokens.keys()].map(solId)).catch(() => new Map<string, Price>());
  const id = tx.transaction.signatures[0];
  const movements: Activity["movements"] = change.lamports ? [{ direction: change.lamports > 0n ? "in" : "out", amount: formatTokenAmount(abs(change.lamports), 9), symbol: "SOL" }] : [];
  let unlisted = 0;
  for (const [mint, t] of change.tokens) {
    const symbol = solSymbol(mint, found.get(solId(mint)));
    if (symbol) movements.push({ direction: t.raw > 0n ? "in" : "out", amount: formatTokenAmount(abs(t.raw), t.decimals), symbol }); else unlisted++;
  }
  return {
    involved: change.involved,
    activity: { chain: "Solana", id, time: tx.blockTime ? new Date(tx.blockTime * 1000).toISOString() : null, status: tx.meta.err ? "failed" : "ok", action: null, movements, fee: change.paidFee ? `${formatTokenAmount(BigInt(tx.meta.fee), 9, 9)} SOL` : null, unlisted, url: `https://solscan.io/tx/${id}` },
  };
}

const getTx = (signature: string) => rpc<SolTx | null>("getTransaction", [signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 }]);
/** Nothing left the wallet and nothing worth naming arrived: a spam token, or a few lamports sent to be noticed. */
const DUST = 10_000n;
const isSpam = (tx: SolTx, owner: string, a: Activity) => { const c = solanaChanges(tx, owner); return !c.paidFee && c.lamports >= 0n && c.lamports < DUST && !a.movements.some((m) => m.symbol !== "SOL"); };
export async function solanaActivity(owner: string, limit: number): Promise<{ items: Activity[]; hidden: number }> {
  const signatures = await rpc<{ signature: string }[]>("getSignaturesForAddress", [owner, { limit }]);
  const txs = await pool(signatures, 3, ({ signature }) => getTx(signature));
  if (txs.includes(null)) throw new SourceError("the Solana node is missing some transactions");
  const all = await Promise.all((txs as SolTx[]).map(async (tx) => ({ tx, a: (await describe(tx, owner)).activity })));
  const items = all.filter(({ tx, a }) => !isSpam(tx, owner, a)).map(({ a }) => a);
  return { items, hidden: all.length - items.length };
}
export async function solanaTx(signature: string, owners: string[]): Promise<{ activity: Activity; involved: boolean } | null> {
  const tx = await getTx(signature);
  if (!tx) return null;
  const owner = owners.find((o) => solanaChanges(tx, o).involved) ?? tx.transaction.message.accountKeys[0].pubkey;
  return { ...(await describe(tx, owner)), involved: owners.includes(owner) };
}
