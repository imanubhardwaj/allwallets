// One way to fetch JSON: a time limit, retries, and a polite gap between requests to each free service.
const GAP_MS: Record<string, number> = { "api.routescan.io": 550, "api.etherscan.io": 350, "api.mainnet-beta.solana.com": 120, "mempool.space": 250, "blockstream.info": 250, "blockchain.info": 250 };
/** Remembers something briefly. Entries hold people's addresses, so they are removed on time, not just ignored. */
export function brief<T>(ms: number, max: number) {
  const entries = new Map<string, { value: T; timer: NodeJS.Timeout; until: number }>();
  const forget = (key: string) => { clearTimeout(entries.get(key)?.timer); entries.delete(key); };
  return {
    get(key: string): T | undefined { const e = entries.get(key); if (e && e.until <= Date.now()) { forget(key); return undefined; } return e?.value; },
    set(key: string, value: T): void {
      forget(key);
      while (entries.size >= max) forget(entries.keys().next().value!);
      entries.set(key, { value, until: Date.now() + ms, timer: setTimeout(() => entries.delete(key), ms).unref() });
    },
    get size() { return entries.size; },
  };
}

const nextSlot = new Map<string, number>();
/** Services that just stopped answering. Skipping them briefly keeps one outage from slowing every question down. */
const resting = new Map<string, number>();
const REST_MS = 20_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A problem worth telling the user about, in words that are safe to show. Never holds text from a remote server. */
export class SourceError extends Error {}

export async function fetchJson(url: string, { body, attempts = 3, timeoutMs = 20_000 }: { body?: unknown; attempts?: number; timeoutMs?: number } = {}): Promise<unknown> {
  const host = new URL(url).hostname;
  let why = "", unreachable = false;
  if ((resting.get(host) ?? 0) > Date.now()) throw new SourceError(`${host} isn't answering`);
  for (let i = 0; i < attempts; i++) {
    const gap = GAP_MS[host] ?? 0;
    const at = Math.max(Date.now(), nextSlot.get(host) ?? 0);
    nextSlot.set(host, at + gap);
    if (at > Date.now()) await sleep(at - Date.now());
    let retryAfter = 0;
    try {
      const res = await fetch(url, {
        signal: AbortSignal.timeout(timeoutMs),
        ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      unreachable = false;
      if (res.ok) return await res.json();
      why = res.status === 429 ? "is limiting requests" : `answered with error ${res.status}`;
      retryAfter = Math.min(5000, 1000 * (Number(res.headers.get("retry-after")) || 0));
      await res.body?.cancel();
      if (res.status < 500 && res.status !== 429) break;
    } catch (e) { why = (e as Error).name === "TimeoutError" ? "took too long" : "couldn't be reached"; unreachable = true; }
    if (i < attempts - 1) await sleep(Math.max(retryAfter, 400 * 2 ** i));
  }
  if (unreachable) resting.set(host, Date.now() + REST_MS);
  throw new SourceError(`${host} ${why}`);
}

/** Runs `work` over `items`, a few at a time, keeping order. */
export async function pool<T, R>(items: T[], size: number, work: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i], i); } }));
  return out;
}

/** Turns any failure into a short reason. Unexpected errors keep their detail in the log only: they can quote remote text. */
export function reason(e: unknown): string {
  if (e instanceof SourceError) return e.message;
  if (process.env.ALLWALLETS_DEBUG) console.error(e);
  return "the network's public node didn't answer";
}
