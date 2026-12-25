// Names are only trusted for tokens on Uniswap's reviewed list. Anyone can create a token with any name, including one
// that impersonates another token or holds instructions meant for an AI.
import { fetchJson } from "../http-json.ts";
import { safeSymbol } from "../prices.ts";
import { NETWORKS } from "./networks.ts";

export interface Token { address: string; symbol: string; decimals: number }
let loaded: Promise<Map<number, Map<string, Token>>> | null = null;
let at = 0;

async function load() {
  const { tokens } = await fetchJson("https://tokens.uniswap.org") as { tokens?: { chainId: number; address: string; symbol: string; decimals: number }[] };
  if (!Array.isArray(tokens) || tokens.length < 100) throw new Error("Unexpected token list");
  const byChain = new Map<number, Map<string, Token>>(Object.values(NETWORKS).map((n) => [n.chainId, new Map()]));
  for (const t of tokens) {
    const chain = byChain.get(t.chainId), symbol = safeSymbol(t.symbol.replace("₮", "T"));
    if (chain && symbol && /^0x[0-9a-fA-F]{40}$/.test(t.address) && Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36) chain.set(t.address.toLowerCase(), { address: t.address.toLowerCase(), symbol, decimals: t.decimals });
  }
  return byChain;
}

export async function tokenList(networkId: string): Promise<Map<string, Token>> {
  if (!loaded || Date.now() - at > 6 * 3_600_000) { at = Date.now(); loaded = load(); loaded.catch(() => { loaded = null; }); }
  return (await loaded).get(NETWORKS[networkId].chainId) ?? new Map();
}
