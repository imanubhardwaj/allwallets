import { createBase58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { HDKey } from "@scure/bip32";
import { p2pkh, p2sh, p2tr, p2wpkh } from "@scure/btc-signer";
import { formatTokenAmount } from "./evm/explain.ts";
import { SourceError, fetchJson, pool } from "./http-json.ts";
import type { Activity, Holding } from "./types.ts";

interface Stats { funded_txo_sum: number; spent_txo_sum: number; tx_count: number }
interface Tx { txid: string; fee: number; status: { confirmed: boolean; block_time?: number }; vin: { prevout: { scriptpubkey_address?: string; value: number } | null }[]; vout: { scriptpubkey_address?: string; value: number }[] }
const APIS = () => (process.env.BITCOIN_API_URL ? [process.env.BITCOIN_API_URL] : ["https://mempool.space/api", "https://blockstream.info/api"]);

async function get(path: string): Promise<unknown> {
  let last: unknown;
  for (const api of APIS()) try { return await fetchJson(`${api}${path}`, { attempts: 2, timeoutMs: 12_000 }); } catch (e) { last = e; }
  throw last;
}

const codec = createBase58check(sha256);
type Kind = "p2pkh" | "p2sh-p2wpkh" | "p2wpkh" | "p2tr";
/** xpub is ambiguous: many wallets use it for every address type, so all four are checked. */
const KINDS: Record<string, Kind[]> = { x: ["p2wpkh", "p2tr", "p2sh-p2wpkh", "p2pkh"], y: ["p2sh-p2wpkh"], z: ["p2wpkh"] };

export function accountKey(pub: string): HDKey {
  const bytes = codec.decode(pub);
  bytes.set([0x04, 0x88, 0xb2, 0x1e]); // ypub and zpub differ from xpub only in these four bytes
  return HDKey.fromExtendedKey(codec.encode(bytes));
}
export function addressAt(account: HDKey, kind: Kind, change: 0 | 1, index: number): string {
  const key = account.deriveChild(change).deriveChild(index).publicKey!;
  const out = kind === "p2wpkh" ? p2wpkh(key) : kind === "p2pkh" ? p2pkh(key) : kind === "p2sh-p2wpkh" ? p2sh(p2wpkh(key)) : p2tr(key.slice(1));
  return out.address!;
}

const GAP = 20; // the standard: 20 unused addresses in a row means there are no more
const STEP = 40, MAX_INDEX = 4000;
interface Used { address: string; sats: number }
const known = new Map<string, { at: number; used: Used[] }>();

/** Balances for many addresses in one request. If that service is down, falls back to asking for one at a time. */
async function stats(addresses: string[]): Promise<(Used & { txs: number })[]> {
  if (!process.env.BITCOIN_API_URL) try {
    const r = await fetchJson(`https://blockchain.info/balance?active=${addresses.join("|")}`, { attempts: 2, timeoutMs: 10_000 }) as Record<string, { final_balance?: number; n_tx?: number }>;
    if (addresses.every((a) => Number.isSafeInteger(r[a]?.final_balance) && Number.isSafeInteger(r[a]?.n_tx))) return addresses.map((address) => ({ address, sats: r[address].final_balance!, txs: r[address].n_tx! }));
  } catch { /* use the fallback */ }
  return pool(addresses, 4, async (address) => {
    const s = await get(`/address/${address}`) as { chain_stats: Stats; mempool_stats: Stats };
    if (!s?.chain_stats || !s.mempool_stats) throw new SourceError("the Bitcoin explorer sent an unexpected answer");
    const sum = (k: keyof Stats) => s.chain_stats[k] + s.mempool_stats[k];
    return { address, sats: sum("funded_txo_sum") - sum("spent_txo_sum"), txs: sum("tx_count") };
  });
}

/** Every address that has been used, with its balance. The extended key itself is never sent anywhere. */
async function used(wallet: string): Promise<Used[]> {
  const hit = known.get(wallet);
  if (hit && Date.now() - hit.at < 60_000) return hit.used;
  let result: Used[];
  if (/^[xyz]pub/.test(wallet)) {
    const account = accountKey(wallet);
    const chains = KINDS[wallet[0]].flatMap((kind) => ([0, 1] as const).map((change) => ({ kind, change })));
    result = (await pool(chains, 2, async ({ kind, change }) => {
      const out: Used[] = [];
      for (let start = 0, last = -1; start - last <= GAP; start += STEP) {
        if (start >= MAX_INDEX) throw new SourceError("this Bitcoin wallet has too many addresses to check");
        const batch = await stats(Array.from({ length: STEP }, (_, i) => addressAt(account, kind, change, start + i)));
        batch.forEach(({ txs, ...u }, i) => { if (txs) { last = start + i; out.push(u); } });
      }
      return out;
    })).flat();
  } else result = await stats([wallet]);
  known.set(wallet, { at: Date.now(), used: result });
  return result;
}

export async function bitcoinHoldings(wallet: string): Promise<Holding[]> {
  const sats = (await used(wallet)).reduce((n, a) => n + a.sats, 0);
  return sats > 0 ? [{ chain: "Bitcoin", symbol: "BTC", raw: BigInt(sats), decimals: 8, priceId: "coingecko:bitcoin", contract: null }] : [];
}

const btc = (sats: number) => formatTokenAmount(BigInt(Math.abs(sats)), 8, 8);
export function readTx(tx: Tx, mine: Set<string>): Activity {
  const spent = tx.vin.reduce((n, v) => n + (mine.has(v.prevout?.scriptpubkey_address ?? "") ? v.prevout!.value : 0), 0);
  const got = tx.vout.reduce((n, v) => n + (mine.has(v.scriptpubkey_address ?? "") ? v.value : 0), 0);
  // With several people's coins as inputs, the fee can't be assigned to one of them, so it stays in the amount.
  const sole = spent > 0 && tx.vin.every((v) => mine.has(v.prevout?.scriptpubkey_address ?? ""));
  const net = got - spent + (sole ? tx.fee : 0);
  return {
    chain: "Bitcoin", id: tx.txid, time: tx.status.block_time ? new Date(tx.status.block_time * 1000).toISOString() : null, status: tx.status.confirmed ? "ok" : "pending",
    action: spent && !net ? "moved between your own addresses" : null,
    movements: net ? [{ direction: net > 0 ? "in" : "out", amount: btc(net), symbol: "BTC" }] : [],
    fee: sole ? `${btc(tx.fee)} BTC` : null, unlisted: 0, url: `https://mempool.space/tx/${tx.txid}`,
  };
}

interface BatchTx { hash: string; time: number; fee: number; block_height?: number | null; inputs: { prev_out?: { addr?: string; value: number } }[]; out: { addr?: string; value: number }[] }
export const fromBatch = (t: BatchTx): Tx => ({
  txid: t.hash, fee: t.fee, status: { confirmed: Boolean(t.block_height), ...(t.block_height ? { block_time: t.time } : {}) },
  vin: t.inputs.map((i) => ({ prevout: i.prev_out ? { scriptpubkey_address: i.prev_out.addr, value: i.prev_out.value } : null })),
  vout: t.out.map((o) => ({ scriptpubkey_address: o.addr, value: o.value })),
});
const MAX_BATCH = 100;

async function history(addresses: string[], limit: number): Promise<Tx[]> {
  if (!process.env.BITCOIN_API_URL) try {
    const chunks = Array.from({ length: Math.ceil(addresses.length / MAX_BATCH) }, (_, i) => addresses.slice(i * MAX_BATCH, (i + 1) * MAX_BATCH));
    const lists = await pool(chunks, 2, async (c) => (await fetchJson(`https://blockchain.info/multiaddr?active=${c.join("|")}&n=${limit}`, { attempts: 2, timeoutMs: 12_000 }) as { txs?: BatchTx[] }).txs);
    if (lists.every(Array.isArray)) return lists.flatMap((l) => l!.map(fromBatch));
  } catch { /* use the fallback */ }
  return (await pool(addresses, 3, async (a) => await get(`/address/${a}/txs`) as Tx[])).flat();
}

export async function bitcoinActivity(wallet: string, limit: number): Promise<Activity[]> {
  const addresses = (await used(wallet)).map((a) => a.address);
  if (!addresses.length) return [];
  const mine = new Set(addresses), when = (t: Tx) => t.status.block_time ?? Number.MAX_SAFE_INTEGER;
  const txs = [...new Map((await history(addresses, limit)).map((t) => [t.txid, t])).values()];
  return txs.sort((a, b) => when(b) - when(a)).slice(0, limit).map((t) => readTx(t, mine));
}

export async function bitcoinTx(id: string, wallets: string[]): Promise<{ activity: Activity; involved: boolean; sentBtc: string }> {
  const tx = await get(`/tx/${id}`) as Tx;
  const mine = new Set((await Promise.all(wallets.map(used))).flat().map((a) => a.address));
  const activity = readTx(tx, mine);
  const involved = [...tx.vin.map((v) => v.prevout?.scriptpubkey_address), ...tx.vout.map((v) => v.scriptpubkey_address)].some((a) => a && mine.has(a));
  return { activity: { ...activity, fee: `${btc(tx.fee)} BTC` }, involved, sentBtc: btc(tx.vout.reduce((n, v) => n + v.value, 0)) };
}

