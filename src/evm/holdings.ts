import type { Holding } from "../types.ts";
import { MULTICALL_ADDRESS, read, readMany, toBig } from "./multicall.ts";
import { NETWORKS } from "./networks.ts";
import { tokenList } from "./tokens.ts";

export async function evmHoldings(networkId: string, owner: string): Promise<Holding[]> {
  const net = NETWORKS[networkId];
  const tokens = [...(await tokenList(networkId)).values()];
  const [native, ...rest] = await readMany(networkId, [read("getEthBalance", MULTICALL_ADDRESS, owner), ...tokens.map((t) => read("balanceOf", t.address, owner))]);
  const wei = toBig(native);
  if (wei === null) throw new Error("No native balance");
  const holdings: Holding[] = [{ chain: net.name, symbol: net.nativeSymbol, raw: wei, decimals: 18, priceId: net.nativePriceId, contract: null }];
  tokens.forEach((t, i) => {
    // Two chains expose their own coin as a "token" too. Counting it twice would double the balance.
    if (t.address === net.nativeAlias) return;
    holdings.push({ chain: net.name, symbol: t.symbol, raw: toBig(rest[i]) ?? 0n, decimals: t.decimals, priceId: `${net.priceChain}:${t.address}`, contract: t.address });
  });
  return holdings.filter((h) => h.raw > 0n);
}
