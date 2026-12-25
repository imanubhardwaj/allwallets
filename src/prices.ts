import { fetchJson, pool } from "./http-json.ts";

export interface Price { usd: number; symbol: string; decimals: number | null }
const cache = new Map<string, { at: number; price: Price | null }>();
const FRESH_MS = 60_000;

/** One plain word. Token creators choose these, so nothing longer gets through. */
export const safeSymbol = (s: unknown): string | null => (typeof s === "string" && /^[A-Za-z0-9.$_+-]{1,12}$/.test(s) ? s : null);

/** Dollar prices from DefiLlama. Coins it doesn't know, or isn't sure about, are left out. */
export async function prices(ids: string[]): Promise<Map<string, Price>> {
  const now = Date.now();
  const missing = [...new Set(ids)].filter((id) => now - (cache.get(id)?.at ?? 0) > FRESH_MS);
  const batches = Array.from({ length: Math.ceil(missing.length / 80) }, (_, i) => missing.slice(i * 80, i * 80 + 80));
  await pool(batches, 4, async (batch) => {
    const { coins = {} } = await fetchJson(`https://coins.llama.fi/prices/current/${batch.map(encodeURIComponent).join(",")}`) as { coins?: Record<string, { price?: number; symbol?: string; decimals?: number; confidence?: number; timestamp?: number }> };
    const byId = new Map(Object.entries(coins).map(([k, v]) => [k.toLowerCase(), v]));
    for (const id of batch) {
      const c = byId.get(id.toLowerCase());
      const good = c && typeof c.price === "number" && Number.isFinite(c.price) && c.price >= 0 && (c.confidence ?? 1) >= 0.8 && now / 1000 - (c.timestamp ?? 0) < 86_400;
      cache.set(id, { at: now, price: good ? { usd: c.price!, symbol: safeSymbol(c.symbol) ?? "", decimals: c.decimals ?? null } : null });
    }
  });
  return new Map(ids.flatMap((id) => { const p = cache.get(id)?.price; return p ? [[id, p] as const] : []; }));
}
