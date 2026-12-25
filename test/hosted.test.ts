import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { hosted } from "../src/hosted.ts";

const SECRET = "a-test-secret-that-is-long-enough-123456", BACK = "https://app.example/callback";
const ETH = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045", BTC = "bc1qgdjqv0av3q56jvd82tkdjpy7gdp9ut8tlqmgrpmv24sq90ecnvqqjwvw97";
const verifier = "v".repeat(50), challenge = createHash("sha256").update(verifier).digest("base64url");
let base = "", http: ReturnType<typeof createServer>;
before(async () => {
  let handle: ReturnType<typeof hosted>;
  http = createServer((q, s) => void handle(q, s));
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`; handle = hosted({ secret: SECRET, url: base });
});
after(() => { http.close(); http.closeAllConnections(); });

const send = (path: string, body: Record<string, string> | [string, string][], headers = {}) => fetch(base + path, { method: "POST", redirect: "manual", body: new URLSearchParams(body), headers });
const register = async (method = "none", redirect_uris = [BACK]) => { const r = await fetch(`${base}/register`, { method: "POST", body: JSON.stringify({ redirect_uris, client_name: "Muse <b>", token_endpoint_auth_method: method }) }); return { status: r.status, ...(await r.json() as any) }; };
const link = (id: string, extra: Record<string, string> = {}) => `/authorize?${new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: BACK, state: "s1", code_challenge: challenge, code_challenge_method: "S256", ...extra })}`;
const wallets = (...w: [string, string][]): [string, string][] => [...w.flatMap(([n, a]) => [["name", n], ["address", a]] as [string, string][]), ["action", "connect"]];
const codeFor = async (id: string, w = wallets(["Main", ETH])) => new URL((await send(link(id), w)).headers.get("location")!).searchParams.get("code")!;
const exchange = async (body: Record<string, string>, headers = {}) => { const r = await send("/token", body, headers); return { status: r.status, ...(await r.json() as any) }; };
const call = async (token: string, name = "list_wallets") => { const r = await fetch(`${base}/mcp`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) }); return { status: r.status, text: await r.text(), auth: r.headers.get("www-authenticate") }; };

test("a person connects, and the app sees only their wallets", async () => {
  const a = await register(), b = await register();
  assert.equal(a.status, 201); assert.equal(a.client_secret, undefined);
  const answer = await send(link(a.client_id), wallets(["Main", ETH])), to = new URL(answer.headers.get("location")!);
  assert.equal(answer.status, 303); assert.equal(to.searchParams.get("state"), "s1"); assert.equal(to.searchParams.get("iss"), base);
  assert.ok(!to.href.includes(ETH));
  const one = await exchange({ grant_type: "authorization_code", client_id: a.client_id, code: to.searchParams.get("code")!, code_verifier: verifier, redirect_uri: BACK });
  const two = await exchange({ grant_type: "authorization_code", client_id: b.client_id, code: await codeFor(b.client_id, wallets(["Savings", BTC])), code_verifier: verifier });
  const first = await call(one.access_token), second = await call(two.access_token);
  assert.match(first.text, new RegExp(ETH)); assert.doesNotMatch(first.text, new RegExp(BTC));
  assert.match(second.text, new RegExp(BTC)); assert.doesNotMatch(second.text, new RegExp(ETH));
  const again = await exchange({ grant_type: "refresh_token", client_id: a.client_id, refresh_token: one.refresh_token });
  assert.match((await call(again.access_token)).text, new RegExp(ETH));
});

test("codes and tokens can't be swapped, reused, changed or used by another app", async () => {
  const a = await register(), b = await register(), code = await codeFor(a.client_id), good = { grant_type: "authorization_code", client_id: a.client_id, code, code_verifier: verifier };
  assert.equal((await exchange({ ...good, client_id: b.client_id })).error, "invalid_grant");
  assert.equal((await exchange({ ...good, code_verifier: "x".repeat(50) })).error, "invalid_grant");
  assert.equal((await exchange({ ...good, code_verifier: "" })).error, "invalid_grant");
  assert.equal((await exchange({ ...good, redirect_uri: "https://other.example/" })).error, "invalid_grant");
  const t = await exchange(good); assert.equal(t.status, 200);
  assert.equal((await exchange(good)).error, "invalid_grant");
  assert.equal((await exchange({ grant_type: "refresh_token", client_id: b.client_id, refresh_token: t.refresh_token })).error, "invalid_grant");
  const flipped = t.access_token.slice(0, 60) + (t.access_token[60] === "A" ? "B" : "A") + t.access_token.slice(61);
  for (const wrong of [t.refresh_token, code, flipped, a.client_id, ""]) assert.equal((await call(wrong)).status, 401);
  assert.match((await call("")).auth!, /resource_metadata="http.*oauth-protected-resource\/mcp"/);
});

test("codes and tokens expire", async (t) => {
  const { client_id } = await register(), start = Date.now(), code = await codeFor(client_id), late = await codeFor(client_id);
  const tokens = await exchange({ grant_type: "authorization_code", client_id, code, code_verifier: verifier });
  t.mock.timers.enable({ apis: ["Date"], now: start + 62_000 });
  assert.equal((await exchange({ grant_type: "authorization_code", client_id, code: late, code_verifier: verifier })).error, "invalid_grant");
  t.mock.timers.setTime(start + 3_605_000); assert.equal((await call(tokens.access_token)).status, 401);
  t.mock.timers.setTime(start + 91 * 86_400_000); assert.equal((await exchange({ grant_type: "refresh_token", client_id, refresh_token: tokens.refresh_token })).error, "invalid_grant");
});

test("an app with a secret must use it, and may skip PKCE", async () => {
  const c = await register("client_secret_post"), path = `/authorize?${new URLSearchParams({ response_type: "code", client_id: c.client_id, redirect_uri: BACK })}`;
  const code = new URL((await send(path, wallets(["Main", ETH]))).headers.get("location")!).searchParams.get("code")!, body = { grant_type: "authorization_code", code };
  assert.equal((await exchange({ ...body, client_id: c.client_id })).status, 401);
  assert.equal((await exchange({ ...body, client_id: c.client_id, client_secret: "wrong" })).status, 401);
  assert.equal((await exchange(body, { authorization: `Basic ${Buffer.from(`${c.client_id}:${c.client_secret}`).toString("base64")}` })).status, 200);
  const open = await register();
  assert.match((await send(`/authorize?${new URLSearchParams({ response_type: "code", client_id: open.client_id, redirect_uri: BACK })}`, wallets(["Main", ETH]))).headers.get("location")!, /error=invalid_request/);
});

test("nobody is sent to an address the app didn't register", async () => {
  const { client_id } = await register();
  for (const path of [link(client_id, { redirect_uri: "https://evil.example/" }), link("made-up")]) { const r = await fetch(base + path, { redirect: "manual" }); assert.equal(r.status, 400); assert.equal(r.headers.get("location"), null); }
  for (const bad of ["http://evil.example/", "javascript:alert(1)", "https://a.example/#x", "https://u:p@a.example/"]) assert.equal((await register("none", [bad])).error, "invalid_redirect_uri");
  assert.equal((await register("none", ["http://localhost:1234/cb"])).status, 201);
});

test("the page is escaped, can't be framed, and never repeats a secret", async () => {
  const { client_id } = await register(), shown = await fetch(base + link(client_id)), html = await shown.text();
  assert.ok(!html.includes("<b>Muse <b>")); assert.match(html, /Muse &#60;b&#62;/); assert.match(html, /app\.example/);
  assert.equal(shown.headers.get("x-frame-options"), "DENY"); assert.match(shown.headers.get("content-security-policy")!, /form-action 'self' https:\/\/app\.example;/);
  const phrase = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
  for (const w of [wallets(["Main", phrase]), wallets([phrase, ETH]), wallets([phrase, ""])]) { const r = await send(link(client_id), w), text = await r.text(); assert.equal(r.status, 400); assert.ok(!text.includes("abandon")); }
  const mixed = await (await send(link(client_id), wallets(["Good", ETH], ['"><script>', "nope"]))).text();
  assert.match(mixed, new RegExp(ETH)); assert.ok(!mixed.includes('"><script>'));
});

test("wrong lists are refused, and cancel and examples work", async () => {
  const { client_id } = await register(), page = async (w: [string, string][]) => (await send(link(client_id), w)).text();
  assert.match(await page([["action", "connect"]]), /at least one/);
  assert.match(await page(wallets(["A", ETH], ["B", ETH])), /twice/);
  assert.match(await page(wallets(["A", ETH], ["a", BTC])), /different name/);
  assert.match(await page(wallets(...Array.from({ length: 9 }, (_, i) => [`W${i}`, ETH] as [string, string]))), /up to 8/);
  assert.match(await page(wallets(["A", "xpub661MyMwAqRbcFtXgS5sYJABqqG9YLmC4Q1Rdap9gSE8NqtwybGhePY2gZ29ESFjqJoCu1Rupje8YtGqsefD265TMg7usUDFdp6W1EGMcet8"])), /aren&#39;t accepted/);
  assert.match((await send(link(client_id), { action: "cancel" })).headers.get("location")!, /error=access_denied/);
  assert.match((await send(link(client_id), { action: "example" })).headers.get("location")!, /code=/);
  assert.equal((await send(link(client_id), { action: "example" }, { "sec-fetch-site": "cross-site" })).status, 400);
});

test("discovery, policies and unknown addresses", async () => {
  const meta = await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json() as any, res = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json() as any;
  assert.equal(meta.token_endpoint, `${base}/token`); assert.equal(res.resource, `${base}/mcp`);
  for (const p of ["/", "/privacy", "/terms"]) assert.equal((await fetch(base + p)).status, 200);
  assert.equal((await fetch(`${base}/nope`)).status, 404);
  assert.equal((await fetch(`${base}/token`, { method: "POST", body: "x".repeat(60_000) })).status, 413);
  assert.throws(() => hosted({ secret: "short", url: base }), /32/);
});
