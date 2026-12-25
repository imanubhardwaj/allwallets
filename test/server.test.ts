import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { webServer } from "../src/web.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url)), ETH = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", TOKEN = "t".repeat(40);
const TOOLS = ["check_before_signing", "explain_transaction", "get_activity", "get_portfolio", "list_approvals", "list_wallets"];
let dir: string, env: Record<string, string>;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), "allwallets-")); env = { PATH: process.env.PATH!, ALLWALLETS_CONFIG: path.join(dir, "c.json") }; process.env.ALLWALLETS_WALLETS = `main=${ETH}`; });
after(async () => { delete process.env.ALLWALLETS_WALLETS; await rm(dir, { recursive: true }); });
const cli = (...args: string[]) => promisify(execFile)(process.execPath, [CLI, ...args], { env }).then((r) => ({ code: 0, ...r }), (e) => e as { code: number; stdout: string; stderr: string });
const text = (r: unknown) => (r as { content: { text: string }[] }).content[0].text;

test("saves wallets privately, and works as an MCP server on this computer", async () => {
  assert.equal((await cli("add", "main", ETH)).code, 0);
  assert.equal((await stat(env.ALLWALLETS_CONFIG)).mode & 0o777, 0o600);
  for (const args of [["add", "main", ETH], ["add", "again", ETH], ["add", "x"], ["remove", "nope"], ["wat"], ["--port", "1", "list"], ["serve", "--port", "x"]]) { const r = await cli(...args); assert.equal(r.code, 1, args.join(" ")); assert.match(r.stderr, /^allwallets: /); }
  const phrase = "abandon ".repeat(11) + "about", refused = await cli("add", "oops", ...phrase.split(" "));
  assert.equal(refused.code, 1); assert.ok(!refused.stderr.includes("abandon")); assert.ok(!(await readFile(env.ALLWALLETS_CONFIG, "utf8")).includes("abandon"));

  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp"], env }));
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), TOOLS); assert.ok(tools.every((t) => t.annotations?.readOnlyHint));
    assert.match(text(await client.callTool({ name: "list_wallets", arguments: {} })), /^main: 0xd8dA/);
    const bad = await client.callTool({ name: "get_portfolio", arguments: { wallet: "nope" } }); assert.ok(bad.isError); assert.match(text(bad), /no wallet called/);
  } finally { await client.close(); }
});

test("over HTTP, nothing is answered without the token", async (t) => {
  assert.throws(() => webServer("short"), /32 characters/);
  const server = webServer(TOKEN); await new Promise<void>((r) => server.listen(0, "127.0.0.1", r)); t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = (body: string, headers = {}) => fetch(`${url}/mcp`, { method: "POST", body, headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers } });
  const auth = { authorization: `Bearer ${TOKEN}` };
  for (const headers of [{}, { authorization: "Bearer wrong" }, { authorization: TOKEN }]) { const r = await post("{}", headers); assert.equal(r.status, 401); assert.ok(!(await r.text()).includes("0xd8")); }
  assert.equal((await post("not json", auth)).status, 400); assert.equal((await post("x".repeat(1_100_000), auth)).status, 413);
  assert.equal((await fetch(`${url}/mcp`, { headers: auth })).status, 405); assert.equal((await fetch(`${url}/other`)).status, 404); assert.equal((await fetch(`${url}/health`)).status, 200);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${url}/mcp`), { requestInit: { headers: auth } }));
  assert.equal((await client.listTools()).tools.length, TOOLS.length); assert.match(text(await client.callTool({ name: "list_wallets" })), /^main/);
  await client.close();
});
