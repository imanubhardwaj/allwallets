// The answers. Each function returns text for the assistant to read and the same facts as data.
import { formatUnits } from "viem";
import { bitcoinActivity, bitcoinHoldings, bitcoinTx } from "./bitcoin.ts";
import { SEARCHED, evmApprovals, type LiveApproval } from "./evm/approvals.ts";
import { formatTokenAmount } from "./evm/explain.ts";
import { evmActivity, hasHistory } from "./evm/history.ts";
import { evmHoldings } from "./evm/holdings.ts";
import { NETWORKS, isHash } from "./evm/networks.ts";
import { ExplainError, explainTx, previewRequest } from "./evm/service.ts";
import { pool, reason } from "./http-json.ts";
import { prices } from "./prices.ts";
import { solanaActivity, solanaHoldings, solanaTx } from "./solana.ts";
import type { Activity, Holding } from "./types.ts";
import { WalletError, looksSecret, shorten, type Wallet } from "./wallets.ts";

export interface Report { text: string; data: Record<string, unknown> }
const NETS = Object.values(NETWORKS);
export const usd = (n: number | null) => (n === null ? "no price" : n > 0 && n < 0.01 ? "<$0.01" : n.toLocaleString("en-US", { style: "currency", currency: "USD" }));
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

export async function portfolio(wallets: Wallet[], minUsd = 1): Promise<Report> {
  const problems: string[] = [];
  let unlisted = 0;
  const jobs = wallets.flatMap((wallet): { wallet: Wallet; chain: string; run: () => Promise<Holding[]> }[] => {
    if (wallet.family === "evm") return NETS.map((n) => ({ wallet, chain: n.name, run: () => evmHoldings(n.id, wallet.address) }));
    if (wallet.family === "bitcoin") return [{ wallet, chain: "Bitcoin", run: () => bitcoinHoldings(wallet.address) }];
    return [{ wallet, chain: "Solana", run: async () => { const r = await solanaHoldings(wallet.address); unlisted += r.unlisted; if (r.skipped) problems.push(`${wallet.name} holds so many Solana tokens that ${r.skipped.toLocaleString("en-US")} weren't checked.`); return r.holdings; } }];
  });
  const read = (await pool(jobs, 8, async ({ wallet, chain, run }) => {
    try { return (await run()).map((h) => ({ ...h, wallet: wallet.name })); } catch (e) { problems.push(`${chain} balances for ${wallet.name} are missing: ${reason(e)}.`); return []; }
  })).flat();
  let priced = new Map<string, { usd: number }>();
  try { priced = await prices(read.map((h) => h.priceId)); } catch (e) { problems.push(`Dollar values are missing: ${reason(e)}.`); }

  const holdings = read.map((h) => {
    const price = priced.get(h.priceId)?.usd ?? null, amount = Number(formatUnits(h.raw, h.decimals));
    return { wallet: h.wallet, chain: h.chain, symbol: h.symbol, amount: formatTokenAmount(h.raw, h.decimals, 8), usd: price === null ? null : amount * price, price, contract: h.contract };
  }).sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  const total = holdings.reduce((n, h) => n + (h.usd ?? 0), 0);
  const groups = (key: "wallet" | "chain" | "symbol") => [...Map.groupBy(holdings.filter((h) => h.usd !== null), (h) => h[key])].map(([name, hs]) => ({ name, usd: hs.reduce((n, h) => n + h.usd!, 0) })).sort((a, b) => b.usd - a.usd);
  const shown = holdings.filter((h) => h.usd !== null && h.usd >= minUsd), small = holdings.filter((h) => h.usd !== null && h.usd < minUsd), unpriced = holdings.filter((h) => h.usd === null);
  const complete = !problems.length;
  const list = (gs: { name: string; usd: number }[]) => gs.slice(0, 8).map((g) => `${g.name} ${usd(g.usd)}${total ? ` (${Math.round((g.usd / total) * 100)}%)` : ""}`).join(", ");
  const text = [
    `${complete ? "Total" : "INCOMPLETE total, the real one may be higher"}: ${usd(total)}`,
    ...problems.map((p) => `! ${p}`),
    ...(wallets.length > 1 ? [`By wallet: ${list(groups("wallet"))}`] : []), ...(total ? [`By chain: ${list(groups("chain"))}`, `By asset: ${list(groups("symbol"))}`] : []), "",
    ...shown.slice(0, 60).map((h) => `${h.wallet} | ${h.chain} | ${h.amount} ${h.symbol} | ${usd(h.usd)}`),
    ...(shown.length > 60 ? [`…and ${count(shown.length - 60, "more holding")}, included in the total.`] : []),
    ...(small.length ? [`${count(small.length, "holding")} under ${usd(minUsd)}, together ${usd(small.reduce((n, h) => n + h.usd!, 0))}, included in the total.`] : []),
    ...(unpriced.length ? [`No price found, so not in the total: ${unpriced.slice(0, 15).map((h) => `${h.amount} ${h.symbol} (${h.chain})`).join(", ")}${unpriced.length > 15 ? ` and ${unpriced.length - 15} more` : ""}.`] : []),
    ...(unlisted ? [`${count(unlisted, "Solana token")} without a reliable price left out. They are usually spam.`] : []),
    "Not included: staked coins, loans, liquidity positions, NFTs, and tokens that aren't on the reviewed list.",
  ].join("\n");
  return { text, data: { total_usd: round(total), complete, problems, as_of: new Date().toISOString(), by_wallet: groups("wallet").map(rounded), by_chain: groups("chain").map(rounded), holdings: holdings.slice(0, 100).map((h) => ({ ...h, usd: h.usd === null ? null : round(h.usd) })), holdings_total: holdings.length } };
}
const round = (n: number) => Math.round(n * 100) / 100;
const rounded = (g: { name: string; usd: number }) => ({ ...g, usd: round(g.usd) });

const line = (a: Activity) => {
  const moves = a.movements.map((m) => `${m.direction === "in" ? "received" : "sent"} ${m.amount} ${m.symbol}`).join(", ");
  return [a.time?.slice(0, 16).replace("T", " ") ?? "waiting to confirm", a.chain, [a.status === "failed" ? "FAILED" : "", moves || (a.action ? "" : "no change to listed coins"), a.action ? `(${a.action})` : "", a.unlisted ? `plus ${count(a.unlisted, "transfer")} of unlisted tokens` : ""].filter(Boolean).join(" "), a.fee ? `fee ${a.fee}` : "", a.url].filter(Boolean).join(" | ");
};

export async function activity(wallets: Wallet[], limit: number): Promise<Report> {
  const problems: string[] = [], noHistory = new Set<string>();
  let hidden = 0;
  const jobs = wallets.flatMap((wallet): { wallet: Wallet; chain: string; run: () => Promise<Activity[]> }[] => {
    if (wallet.family === "bitcoin") return [{ wallet, chain: "Bitcoin", run: () => bitcoinActivity(wallet.address, limit) }];
    if (wallet.family === "solana") return [{ wallet, chain: "Solana", run: async () => { const r = await solanaActivity(wallet.address, Math.min(limit + 5, 25)); hidden += r.hidden; return r.items; } }];
    return NETS.flatMap((n) => {
      if (!hasHistory(n.id)) { noHistory.add(n.name); return []; }
      return [{ wallet, chain: n.name, run: async () => { const r = await evmActivity(n.id, wallet.address, limit); hidden += r.hidden; return r.items; } }];
    });
  });
  const items = (await pool(jobs, 6, async ({ wallet, chain, run }) => {
    try { return (await run()).map((a) => ({ wallet: wallet.name, ...a })); } catch (e) { problems.push(`${chain} history for ${wallet.name} is missing: ${reason(e)}.`); return []; }
  })).flat().sort((a, b) => (b.time ?? "9").localeCompare(a.time ?? "9")).slice(0, limit);
  if (noHistory.size) problems.push(`History isn't available for ${[...noHistory].join(", ")} without an Etherscan API key, so activity there isn't shown.`);
  const text = [...problems.map((p) => `! ${p}`), items.length ? "Newest first, times in UTC:" : "No activity found on the chains that were checked.", ...items.map((a) => `${wallets.length > 1 ? `${a.wallet} | ` : ""}${line(a)}`), ...(hidden ? [`${count(hidden, "transaction")} hidden: they only brought in unlisted tokens or dust, which is almost always spam.`] : [])].join("\n");
  return { text, data: { complete: !problems.length, problems, items, hidden_spam: hidden } };
}

export async function approvals(wallets: Wallet[]): Promise<Report> {
  const evm = wallets.filter((w) => w.family === "evm");
  if (!evm.length) return { text: "Approvals only exist on Ethereum-style chains, and none of these wallets use them.", data: { approvals: [], complete: true, problems: [] } };
  const problems: string[] = [], partial = new Set<string>(), recent = new Set<string>();
  const found = (await pool(evm.flatMap((wallet) => NETS.map((n) => ({ wallet, n }))), 6, async ({ wallet, n }) => {
    try { const r = await evmApprovals(n.id, wallet.address); if (r.coverage === "known-apps") partial.add(n.name); if (r.coverage === "recent") recent.add(n.name); return r.approvals.map((a) => ({ wallet: wallet.name, ...a })); }
    catch (e) { problems.push(`${n.name} approvals for ${wallet.name} are missing: ${reason(e)}.`); return []; }
  })).flat();
  const priced = await prices(found.flatMap((a) => (a.exposed ? [a.exposed.priceId] : []))).catch(() => new Map<string, { usd: number }>());
  const risk = (a: LiveApproval) => { const p = a.exposed && priced.get(a.exposed.priceId); return p ? Number(formatUnits(a.exposed!.raw, a.exposed!.decimals)) * p.usd : null; };
  const items = found.map(({ exposed: _, ...a }, i) => ({ ...a, at_risk_usd: risk(found[i]) })).sort((a, b) => Number(!!a.spenderLabel) - Number(!!b.spenderLabel) || (b.at_risk_usd ?? 0) - (a.at_risk_usd ?? 0));
  const chains = [...partial];
  // Old approvals for unreviewed tokens can run into the thousands. Known apps holding those carry little risk, so count them.
  const noise = (a: (typeof items)[number]) => a.spenderLabel !== null && a.at_risk_usd === null && !a.nft;
  const shown = items.filter((a) => !noise(a)), quiet = items.filter(noise);
  const text = [
    ...problems.map((p) => `! ${p}`),
    ...(chains.length ? [`! Partial check on ${chains.join(", ")}: only well-known apps and coins held now were checked. Other approvals may exist. https://revoke.cash can list them all.`] : []),
    ...(recent.size ? [`! On ${[...recent].join(", ")}, only the latest ${SEARCHED.toLocaleString("en-US")} transactions were searched, so older approvals may be missing.`] : []),
    items.length ? `${count(items.length, "live approval")}, unrecognised apps first:` : "No live approvals found in what was checked.",
    ...shown.slice(0, 50).map((a) => `${evm.length > 1 ? `${a.wallet} | ` : ""}${a.chain} | ${a.spenderLabel ?? `UNRECOGNISED ${a.spender}`}${a.via === "Permit2" ? " (through Permit2)" : ""} can move ${a.nft ? `${a.amount} (${a.token})` : a.unlimited ? `unlimited ${a.token}` : `${a.amount}${a.token.startsWith("unlisted") ? ` of ${a.token}` : ""}`}${a.at_risk_usd ? ` | ${usd(a.at_risk_usd)} exposed now` : ""}`),
    ...(shown.length > 50 ? [`…and ${shown.length - 50} more.`] : []),
    ...(quiet.length ? [`${count(quiet.length, "more approval")} to well-known apps, for tokens that aren't on the reviewed list or have no price.`] : []),
    ...(items.length ? ["Unrecognised means this tool has no label for the app, not that it is malicious. Approvals granted by signature alone can't be found this way."] : []),
  ].join("\n");
  return { text, data: { complete: !problems.length && !chains.length && !recent.size, problems, partially_checked: [...chains, ...recent], approvals_total: items.length, approvals: [...shown, ...quiet].slice(0, 200).map((a) => ({ ...a, at_risk_usd: a.at_risk_usd === null ? null : round(a.at_risk_usd) })) } };
}

export async function transaction(input: string, wallets: Wallet[], network?: string): Promise<Report> {
  const id = input.trim().replace(/^https?:\/\/[^\s]*\/tx\/([0-9A-Za-z]+).*$/, "$1");
  const of = (family: Wallet["family"]) => wallets.filter((w) => w.family === family).map((w) => w.address);
  if (/^[0-9a-f]{64}$/i.test(id)) {
    const r = await bitcoinTx(id.toLowerCase(), of("bitcoin")).catch(() => { throw new WalletError("That Bitcoin transaction couldn't be found. If it's from an Ethereum-style chain, put 0x in front."); });
    return { text: r.involved ? line(r.activity) : `None of your saved wallets are part of this Bitcoin transaction. It pays out ${r.sentBtc} BTC in total, including change. Fee ${r.activity.fee}. ${r.activity.url}`, data: { ...r } };
  }
  if (isHash(id)) {
    const mine = of("evm");
    let e = await explainTx({ hash: id, network });
    for (const perspective of mine) {
      if (mine.some((m) => m.toLowerCase() === e.perspective)) break;
      const seen = await explainTx({ hash: id, network: e.network, perspective });
      if (seen.flows.length || seen.approvals.length) e = seen;
    }
    const inferred = e.flows.some((f) => f.inferred);
    return { text: [e.headline, `${NETWORKS[e.network].name}, ${e.timestamp ?? "time unknown"}, fee ${e.fee.formatted} ${e.fee.symbol}`, ...e.warnings.map((w) => `! ${w}`), ...(e.confidence === "medium" && !inferred ? ["Some of this transaction couldn't be read, so details may be missing."] : []), e.explorerUrl].join("\n"), data: { ...e } };
  }
  if (/^[1-9A-HJ-NP-Za-km-z]{86,88}$/.test(id)) {
    const r = await solanaTx(id, of("solana"));
    if (!r) throw new WalletError("That Solana transaction couldn't be found.");
    return { text: `${r.involved ? "" : "None of your saved wallets are part of this. Seen from the wallet that paid the fee: "}${line(r.activity)}`, data: { ...r } };
  }
  throw new WalletError("That isn't a transaction ID. Paste an Ethereum hash, a Solana signature, a Bitcoin transaction ID, or an explorer link.");
}

export async function check(request: string, wallets: Wallet[], from?: string, network?: string): Promise<Report> {
  if (looksSecret(request)) throw new WalletError("That looks like a private key or recovery phrase. Don't share it with anyone, including an AI. If you already pasted it somewhere, treat the wallet as stolen and move your funds.");
  const evm = wallets.filter((w) => w.family === "evm");
  const p = await previewRequest({ request, from: from ?? (evm.length === 1 ? evm[0].address : undefined), network }).catch((e) => {
    // One saved wallet is only a guess at who is signing. If the request names another, use that.
    if (e instanceof ExplainError && e.code === "from_mismatch" && !from) return previewRequest({ request, network });
    throw e;
  });
  const verdict = { danger: "DANGER", caution: "CAUTION", "no-red-flags": "No red flags found, which isn't a guarantee" }[p.verdict];
  return { text: [`${verdict}: ${p.headline}`, ...p.risks.map((r) => `! ${r.text}`), ...p.details.map((d) => `${d.label}: ${d.value}`), ...(p.fee ? [`Network fee: about ${p.fee.formatted} ${p.fee.symbol}`] : []), ...p.notes, "Nothing was signed or sent."].join("\n"), data: { ...p } };
}

export const walletList = (wallets: Wallet[]): Report => ({
  text: wallets.length ? wallets.map((w) => `${w.name}: ${w.address.length > 70 ? shorten(w.address) : w.address} (${{ evm: "Ethereum and compatible chains", solana: "Solana", bitcoin: "Bitcoin" }[w.family]})`).join("\n") : "No wallets saved yet. Run: allwallets add <name> <address>",
  data: { wallets: wallets.map((w) => ({ ...w, address: w.address.length > 70 ? shorten(w.address) : w.address })) },
});
