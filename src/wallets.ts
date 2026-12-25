// Which wallets to look at. Only public addresses are ever stored.
import { promises as fs } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { base58, createBase58check } from "@scure/base";
import { sha256 } from "@noble/hashes/sha2.js";
import { Address } from "@scure/btc-signer";
import { getAddress, isAddress } from "viem";

export type Family = "evm" | "solana" | "bitcoin";
export interface Wallet { name: string; address: string; family: Family }
export class WalletError extends Error {}

const base58check = createBase58check(sha256);
const SECRET = "That looks like a private key or recovery phrase, not an address. Nothing was saved. If you pasted it into a chat or a website, treat that wallet as stolen: move your funds to a new one.";

function decoded(text: string, codec: { decode(s: string): Uint8Array }): Uint8Array | null { try { return codec.decode(text); } catch { return null; } }

export function looksSecret(text: string): boolean {
  const t = text.trim();
  if (/^[a-z]+(\s+[a-z]+){11,23}$/i.test(t)) return true; // recovery phrase
  if (/^[xyzt]prv/i.test(t)) return true;
  if (/^(0x)?[0-9a-f]{64}$/i.test(t)) return true; // raw key (or a transaction ID, which isn't an address either)
  if (/^\[(\s*\d{1,3}\s*,){31,}\s*\d{1,3}\s*\]$/.test(t)) return true; // Solana key file
  const check = decoded(t, base58check);
  if (check && check[0] === 0x80 && (check.length === 33 || check.length === 34)) return true; // Bitcoin WIF
  return decoded(t, base58)?.length === 64; // Solana secret key
}

/** Works out what kind of address this is. Checksums catch typing mistakes. */
export function parseAddress(input: string): { address: string; family: Family } {
  const text = input.trim();
  if (looksSecret(text)) throw new WalletError(SECRET);
  if (/^0x[0-9a-f]{40}$/i.test(text)) {
    if (!isAddress(text, { strict: true })) throw new WalletError("That Ethereum address has a typing mistake: its checksum doesn't match.");
    return { address: getAddress(text), family: "evm" };
  }
  if (/^[xyz]pub/.test(text)) {
    if (decoded(text, base58check)?.length !== 78) throw new WalletError("That Bitcoin extended public key has a typing mistake.");
    return { address: text, family: "bitcoin" };
  }
  if (/^(bc1|[13])/i.test(text)) {
    try { Address().decode(text); return { address: /^bc1/i.test(text) ? text.toLowerCase() : text, family: "bitcoin" }; }
    catch { if (/^bc1/i.test(text)) throw new WalletError("That Bitcoin address has a typing mistake."); }
  }
  if (decoded(text, base58)?.length === 32) return { address: text, family: "solana" };
  if (/\.(eth|sol)$/i.test(text)) throw new WalletError("Names like that aren't supported yet. Use the address itself.");
  throw new WalletError("That isn't an Ethereum, Solana or Bitcoin address.");
}

export const configFile = () => process.env.ALLWALLETS_CONFIG ?? path.join(process.env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config"), "allwallets", "config.json");
interface Config { wallets: { name: string; address: string }[]; token?: string }

export async function readConfig(): Promise<Config> {
  let text: string;
  try { text = await fs.readFile(configFile(), "utf8"); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return { wallets: [] }; throw e; }
  try { const c = JSON.parse(text); if (Array.isArray(c.wallets)) return c; } catch { /* reported below */ }
  throw new WalletError(`${configFile()} is damaged. Fix or delete it.`);
}
export async function writeConfig(config: Config): Promise<void> {
  const file = configFile(), temp = `${file}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await fs.writeFile(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, file);
}

export function toWallet(name: string, address: string): Wallet {
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,39}$/u.test(name) || looksSecret(name)) throw new WalletError("Wallet names can use letters, numbers, spaces, dots and dashes, up to 40 characters.");
  return { name, ...parseAddress(address) };
}

/** Saved wallets, or the ones in ALLWALLETS_WALLETS ("main=0x…, savings=bc1…") if that is set. */
export async function loadWallets(): Promise<Wallet[]> {
  const env = process.env.ALLWALLETS_WALLETS;
  const pairs = env === undefined ? (await readConfig()).wallets : env.split(",").filter((s) => s.trim()).map((s) => {
    const at = s.indexOf("=");
    if (at < 1) throw new WalletError('ALLWALLETS_WALLETS should look like "main=0x…, savings=bc1…".');
    return { name: s.slice(0, at).trim(), address: s.slice(at + 1).trim() };
  });
  return pairs.map((p) => toWallet(p.name, p.address));
}

export const shorten = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** Picks wallets by name or address. With neither, all of them. */
export function pick(wallets: Wallet[], query?: string): Wallet[] {
  if (!query?.trim()) {
    if (!wallets.length) throw new WalletError("No wallets are saved yet. Give an address, or run: allwallets add <name> <address>");
    return wallets;
  }
  const q = query.trim();
  const named = wallets.filter((w) => w.name.toLowerCase() === q.toLowerCase());
  if (named.length) return named;
  if (/^[\w .-]{1,40}$/.test(q) && !/^(0x|bc1|[xyz]pub)/i.test(q) && q.length < 26) throw new WalletError(`There's no wallet called "${q}".${wallets.length ? ` Saved wallets: ${wallets.map((w) => w.name).join(", ")}.` : ""}`);
  const parsed = parseAddress(q);
  return [wallets.find((w) => w.address === parsed.address) ?? { name: shorten(parsed.address), ...parsed }];
}
