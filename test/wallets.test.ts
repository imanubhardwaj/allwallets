import assert from "node:assert/strict";
import { test } from "node:test";
import { accountKey, addressAt, bitcoinHoldings, readTx } from "../src/bitcoin.ts";
import { looksSecret, parseAddress, pick, toWallet } from "../src/wallets.ts";
import { network } from "./helpers.ts";

const ETH = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", SOL = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
// From the BIP-84 specification's test vectors.
const ZPUB = "zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs";

test("recognises each kind of address", () => {
  assert.equal(parseAddress(ETH.toLowerCase()).address, ETH);
  assert.equal(parseAddress(SOL).family, "solana");
  for (const a of ["1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa", "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy", "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu", ZPUB]) assert.equal(parseAddress(a).family, "bitcoin", a);
});
test("catches typing mistakes", () => {
  for (const bad of [ETH.replace("dA6B", "da6B"), "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyx", ZPUB.replace("4Q2A", "4Q2B"), "hello", "vitalik.eth", ""]) assert.throws(() => parseAddress(bad), { name: "Error" }, bad);
});
test("refuses private keys and recovery phrases without repeating them", () => {
  // Published test values, not real wallets.
  const secrets = ["abandon ".repeat(11) + "about", "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", "5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ", `[${Array(64).fill(7).join(",")}]`,
    "xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi"];
  for (const s of secrets) { assert.ok(looksSecret(s), s.slice(0, 8)); assert.throws(() => parseAddress(s), (e: Error) => /private key or recovery phrase/.test(e.message) && !e.message.includes(s.trim())); }
  assert.throws(() => toWallet(secrets[1], ETH));
});
test("derives the addresses in the BIP-84 specification", () => {
  const key = accountKey(ZPUB);
  assert.equal(addressAt(key, "p2wpkh", 0, 0), "bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu");
  assert.equal(addressAt(key, "p2wpkh", 0, 1), "bc1qnjg0jd8228aq7egyzacy8cys3knf9xvrerkf9g");
  assert.equal(addressAt(key, "p2wpkh", 1, 0), "bc1q8c6fshw2dlwun7ekn9qwf37cu2rn755upcp6el");
});
test("derives the address in the BIP-86 specification", () => {
  const key = accountKey("xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ");
  assert.equal(addressAt(key, "p2tr", 0, 0), "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr");
});
test("adds up an extended key's addresses, past gaps, without sending the key anywhere", async () => {
  const key = accountKey(ZPUB), funded = new Map([[addressAt(key, "p2wpkh", 0, 3), 1000], [addressAt(key, "p2wpkh", 0, 22), 200], [addressAt(key, "p2wpkh", 0, 41), 7], [addressAt(key, "p2wpkh", 1, 0), 30]]);
  const calls = network((url) => Object.fromEntries(url.searchParams.get("active")!.split("|").map((a) => [a, { final_balance: funded.get(a) ?? 0, n_tx: funded.has(a) ? 2 : 0 }])));
  assert.equal((await bitcoinHoldings(ZPUB))[0].raw, 1237n);
  assert.ok(calls.length <= 4, `${calls.length} requests`);
  assert.ok(!calls.some((c) => c.includes("pub")));
});
test("uses the second Bitcoin service when the first is down", async () => {
  const zero = { funded_txo_sum: 0, spent_txo_sum: 0, tx_count: 0 };
  network((url) => { if (url.hostname !== "mempool.space") throw new Error("down"); return { chain_stats: { funded_txo_sum: 9, spent_txo_sum: 4, tx_count: 2 }, mempool_stats: zero }; });
  assert.equal((await bitcoinHoldings("1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa"))[0].raw, 5n);
});
test("reads Bitcoin payments from the owner's side", () => {
  const tx = (vin: [string, number][], vout: [string, number][]) => ({ txid: "t", fee: 10, status: { confirmed: true, block_time: 1 }, vin: vin.map(([a, value]) => ({ prevout: { scriptpubkey_address: a, value } })), vout: vout.map(([a, value]) => ({ scriptpubkey_address: a, value })) });
  const mine = new Set(["me", "change"]);
  assert.deepEqual(readTx(tx([["me", 1000]], [["shop", 300], ["change", 690]]), mine).movements, [{ direction: "out", amount: "0.000003", symbol: "BTC" }]);
  assert.deepEqual(readTx(tx([["x", 1000]], [["me", 990]]), mine).movements, [{ direction: "in", amount: "0.0000099", symbol: "BTC" }]);
  assert.equal(readTx(tx([["me", 1000]], [["change", 990]]), mine).action, "moved between your own addresses");
});
test("picks wallets by name or address", () => {
  const saved = [toWallet("Main", ETH), toWallet("cold", SOL)];
  assert.deepEqual(pick(saved).length, 2);
  assert.equal(pick(saved, "main")[0].address, ETH);
  assert.equal(pick(saved, ETH.toLowerCase())[0].name, "Main");
  assert.equal(pick([], SOL)[0].family, "solana");
  assert.throws(() => pick(saved, "nope"), /Saved wallets: Main, cold/);
  assert.throws(() => pick([]), /No wallets/);
});

test("short-term memory forgets on time and stays small", async (t) => {
  const { brief } = await import("../src/http-json.ts");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const m = brief<number>(1000, 2);
  m.set("a", 1); m.set("b", 2); m.set("c", 3);
  assert.equal(m.get("a"), undefined); assert.equal(m.get("c"), 3); assert.equal(m.size, 2);
  t.mock.timers.tick(1000); assert.equal(m.size, 0);
});
