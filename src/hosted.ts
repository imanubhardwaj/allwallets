// The public version: many people, each with their own wallets, and no database.
// Everything the server needs to remember is encrypted into the keys it hands out (OAuth 2.1).
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { CONNECT_SCRIPT, EXAMPLES, MAX_WALLETS, connect, home, page, privacy, terms } from "./pages.ts";
import { WalletError, looksSecret, toWallet, type Wallet } from "./wallets.ts";
import { HttpError, handleMcp, readBody, rpcError, sameText } from "./web.ts";

const CODE_SECONDS = 60, ACCESS_SECONDS = 3600, REFRESH_SECONDS = 90 * 86_400;
const MAX_FORM = 50_000;
const now = () => Math.floor(Date.now() / 1000);
const hash = (s: string) => createHash("sha256").update(s).digest("base64url");

type Kind = "client" | "code" | "access" | "refresh";
const pairs = z.array(z.tuple([z.string(), z.string()])).min(1).max(MAX_WALLETS);
const shapes = {
  client: z.object({ n: z.string(), r: z.array(z.string()), s: z.boolean() }),
  code: z.object({ w: pairs, c: z.string(), r: z.string(), p: z.string().optional(), e: z.number() }),
  access: z.object({ w: pairs, e: z.number() }),
  refresh: z.object({ w: pairs, c: z.string(), e: z.number() }),
};
class OAuthError extends Error { code: string; status: number; constructor(code: string, message: string, status = 400) { super(message); this.code = code; this.status = status; } }

/** Encrypts small records. The kind is authenticated too, so a refresh token can't be used as an access token. */
function vault(secret: string) {
  const key = Buffer.from(hkdfSync("sha256", secret, "", "allwallets seal v1", 32));
  return {
    seal(kind: Kind, value: unknown): string {
      const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(kind));
      const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64url");
    },
    open<K extends Kind>(kind: K, text: string): z.infer<(typeof shapes)[K]> | null {
      try {
        const raw = Buffer.from(text, "base64url");
        if (raw.length < 29) return null;
        const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(kind)).setAuthTag(raw.subarray(12, 28));
        const value = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
        const parsed = shapes[kind].safeParse(value);
        if (!parsed.success || ("e" in parsed.data && parsed.data.e < now())) return null;
        return parsed.data as z.infer<(typeof shapes)[K]>;
      } catch { return null; }
    },
    clientSecret: (id: string) => createHmac("sha256", key).update(`client secret ${id}`).digest("base64url"),
  };
}

function redirectAllowed(uri: string): boolean {
  if (uri.length > 500 || !URL.canParse(uri)) return false;
  const u = new URL(uri);
  return !u.hash && !u.username && !u.password && (u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)));
}

export function hosted({ secret, url }: { secret: string; url: string }) {
  if (secret.length < 32) throw new Error("ALLWALLETS_SECRET must have at least 32 characters.");
  const base = new URL(url).origin, box = vault(secret), used = new Map<string, number>();
  const metadata = {
    issuer: base, authorization_endpoint: `${base}/authorize`, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`,
    response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"], scopes_supported: ["wallets:read"], authorization_response_iss_parameter_supported: true,
    service_documentation: `${base}/`, op_policy_uri: `${base}/privacy`, op_tos_uri: `${base}/terms`,
  };
  const resource = { resource: `${base}/mcp`, authorization_servers: [base], scopes_supported: ["wallets:read"], bearer_methods_supported: ["header"], resource_name: "allwallets", resource_policy_uri: `${base}/privacy`, resource_tos_uri: `${base}/terms` };

  const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", ...headers }); res.end(JSON.stringify(body)); };
  function html(res: ServerResponse, status: number, title: string, body: string, o: { script?: string; formTo?: string } = {}): void {
    const nonce = randomBytes(16).toString("base64");
    res.writeHead(status, {
      "content-type": "text/html; charset=utf-8", "cache-control": o.script ? "no-store" : "no-cache", "x-frame-options": "DENY", "referrer-policy": "same-origin",
      "content-security-policy": `default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; form-action 'self'${o.formTo ? ` ${o.formTo}` : ""}; frame-ancestors 'none'; base-uri 'none'`,
    });
    res.end(page(title, body, nonce, o.script));
  }

  async function register(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const text = await readBody(req, MAX_FORM);
    let raw: unknown;
    try { raw = JSON.parse(text); } catch { throw new OAuthError("invalid_client_metadata", "That isn't valid JSON."); }
    const parsed = z.object({ redirect_uris: z.array(z.string()).min(1).max(10), client_name: z.string().max(200).optional(), token_endpoint_auth_method: z.enum(["none", "client_secret_post", "client_secret_basic"]).default("client_secret_basic") }).safeParse(raw);
    if (!parsed.success) throw new OAuthError("invalid_client_metadata", "redirect_uris is required.");
    const { redirect_uris, token_endpoint_auth_method: method } = parsed.data;
    if (!redirect_uris.every(redirectAllowed)) throw new OAuthError("invalid_redirect_uri", "Redirect addresses must use https, or http on this computer.");
    const client_name = (parsed.data.client_name ?? "").replace(/[\p{C}\s]+/gu, " ").trim().slice(0, 60) || "An app";
    const client_id = box.seal("client", { n: client_name, r: redirect_uris, s: method !== "none" });
    json(res, 201, { client_id, client_id_issued_at: now(), client_name, redirect_uris, token_endpoint_auth_method: method, grant_types: metadata.grant_types_supported, response_types: ["code"], ...(method !== "none" && { client_secret: box.clientSecret(client_id), client_secret_expires_at: 0 }) });
  }

  async function authorize(req: IncomingMessage, res: ServerResponse, q: URLSearchParams): Promise<void> {
    const stop = (message: string) => html(res, 400, "Can't connect", `<h1>Can't connect</h1><p>${message}</p><p>Go back to your AI app and try again.</p>`);
    const id = q.get("client_id") ?? "", client = box.open("client", id);
    if (!client) return stop("This link doesn't come from an app we recognise.");
    const redirect = q.get("redirect_uri") ?? (client.r.length === 1 ? client.r[0] : "");
    if (!client.r.includes(redirect)) return stop("The return address doesn't match the app.");
    // From here on, problems are reported to the app itself.
    const back = (params: Record<string, string>) => {
      const to = new URL(redirect), state = q.get("state");
      for (const [k, v] of Object.entries({ ...params, iss: base, ...(state !== null && { state }) })) to.searchParams.set(k, v);
      res.writeHead(303, { location: to.href, "cache-control": "no-store", "referrer-policy": "no-referrer" }); res.end();
    };
    const challenge = q.get("code_challenge") ?? undefined, target = q.get("resource");
    if (q.get("response_type") !== "code") return back({ error: "unsupported_response_type" });
    if (challenge ? q.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge) : !client.s) return back({ error: "invalid_request", error_description: "PKCE with S256 is required." });
    if (target && ![resource.resource, base, `${base}/`].includes(target)) return back({ error: "invalid_target" });

    const show = (error?: string, values: { name: string; address: string }[] = []) => html(res, error ? 400 : 200, "Connect your wallets", connect({ client: client.n, host: new URL(redirect).host, error, values }), { script: CONNECT_SCRIPT, formTo: new URL(redirect).origin });
    if (req.method === "GET") return show();
    const site = req.headers["sec-fetch-site"];
    if (site && site !== "same-origin") return stop("That request came from another website.");
    const form = new URLSearchParams(await readBody(req, MAX_FORM)), action = form.get("action");
    if (action === "cancel") return back({ error: "access_denied" });
    const names = form.getAll("name"), typed = form.getAll("address").map((address, i) => ({ name: (names[i] ?? "").trim(), address: address.trim() })).filter((w) => w.address || w.name);
    // Never send a secret back to the page, even to the person who typed it.
    const safe = typed.map((w) => ({ name: looksSecret(w.name) ? "" : w.name, address: looksSecret(w.address) ? "" : w.address }));
    let wallets: Wallet[];
    try {
      const chosen = action === "example" ? EXAMPLES : typed;
      if (!chosen.length) throw new WalletError("Enter at least one public address.");
      if (chosen.length > MAX_WALLETS) throw new WalletError(`You can add up to ${MAX_WALLETS} wallets.`);
      wallets = chosen.map((w, i) => { if (!w.address) throw new WalletError(`Enter an address for "${looksSecret(w.name) ? "" : w.name}".`); return toWallet(w.name || `Wallet ${i + 1}`, w.address); });
      if (wallets.some((w) => /^[xyz]pub/.test(w.address))) throw new WalletError("Extended public keys aren't accepted here, because they reveal every address you'll ever use. Add single addresses, or run allwallets on your own computer.");
      if (new Set(wallets.map((w) => w.name.toLowerCase())).size < wallets.length) throw new WalletError("Give each wallet a different name.");
      if (new Set(wallets.map((w) => w.address)).size < wallets.length) throw new WalletError("One address is in the list twice.");
    } catch (e) { if (e instanceof WalletError) return show(e.message, safe); throw e; }
    back({ code: box.seal("code", { w: wallets.map((w) => [w.name, w.address]), c: hash(id), r: redirect, p: challenge, e: now() + CODE_SECONDS }) });
  }

  async function token(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req, MAX_FORM));
    let id = form.get("client_id") ?? "", given = form.get("client_secret") ?? "";
    const basic = /^Basic ([\w+/=-]+)$/i.exec(req.headers.authorization ?? "");
    if (basic) {
      const text = Buffer.from(basic[1], "base64").toString("utf8"), at = text.indexOf(":");
      try { id = decodeURIComponent(text.slice(0, at)); given = decodeURIComponent(text.slice(at + 1)); } catch { throw new OAuthError("invalid_client", "The client details are malformed.", 401); }
    }
    const client = box.open("client", id);
    if (!client || (client.s && !sameText(given, box.clientSecret(id)))) throw new OAuthError("invalid_client", "Unknown client or wrong secret.", 401);
    const bad = new OAuthError("invalid_grant", "That code or token is wrong, expired or already used.");
    const issue = (w: [string, string][]) => json(res, 200, { access_token: box.seal("access", { w, e: now() + ACCESS_SECONDS }), token_type: "Bearer", expires_in: ACCESS_SECONDS, scope: "wallets:read", refresh_token: box.seal("refresh", { w, c: hash(id), e: now() + REFRESH_SECONDS }) });
    if (form.get("grant_type") === "refresh_token") {
      const r = box.open("refresh", form.get("refresh_token") ?? "");
      if (!r || r.c !== hash(id)) throw bad;
      return issue(r.w);
    }
    if (form.get("grant_type") !== "authorization_code") throw new OAuthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
    const text = form.get("code") ?? "", code = box.open("code", text), verifier = form.get("code_verifier") ?? "";
    if (!code || code.c !== hash(id) || (form.has("redirect_uri") && form.get("redirect_uri") !== code.r)) throw bad;
    if (code.p ? hash(verifier) !== code.p : verifier) throw bad;
    // Best effort: another copy of the server wouldn't know. The short lifetime and PKCE or client secret cover that.
    const mark = Buffer.from(text, "base64url").toString("base64url");
    for (const [k, e] of used) if (e < now()) used.delete(k);
    if (used.has(mark)) throw bad;
    used.set(mark, code.e);
    issue(code.w);
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("x-content-type-options", "nosniff");
    if (base.startsWith("https:")) res.setHeader("strict-transport-security", "max-age=31536000");
    try {
      const { pathname, searchParams } = new URL(req.url ?? "/", base), get = req.method === "GET" || req.method === "HEAD", post = req.method === "POST";
      const open = pathname === "/mcp" || pathname === "/token" || pathname === "/register" || pathname.startsWith("/.well-known/");
      if (open) { // Safe for any website to call: there are no cookies, only keys sent on purpose.
        res.setHeader("access-control-allow-origin", "*"); res.setHeader("access-control-expose-headers", "www-authenticate");
        if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-methods": "GET, POST", "access-control-allow-headers": "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name", "access-control-max-age": "86400" }); return void res.end(); }
      }
      if (pathname === "/mcp") {
        const access = box.open("access", /^Bearer ([\w-]+)$/i.exec(req.headers.authorization ?? "")?.[1] ?? "");
        if (!access) { req.resume(); return rpcError(res, 401, "Connect allwallets to continue.", { "www-authenticate": `Bearer ${req.headers.authorization ? 'error="invalid_token", ' : ""}resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="wallets:read"` }); }
        return await handleMcp(req, res, async () => access.w.map(([name, address]) => toWallet(name, address)));
      }
      if (get && ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"].includes(pathname)) return json(res, 200, resource);
      if (get && pathname === "/.well-known/oauth-authorization-server") return json(res, 200, metadata);
      if (post && pathname === "/register") return await register(req, res);
      if (post && pathname === "/token") return await token(req, res);
      if ((get || post) && pathname === "/authorize") return await authorize(req, res, searchParams);
      if (get && pathname === "/") return html(res, 200, "allwallets: ask your AI about your crypto wallets", home(base));
      if (get && pathname === "/privacy") return html(res, 200, "Privacy · allwallets", privacy);
      if (get && pathname === "/terms") return html(res, 200, "Terms · allwallets", terms);
      if (get && pathname === "/health") { res.writeHead(200, { "content-type": "text/plain" }); return void res.end("ok"); }
      req.resume(); html(res, 404, "Not found", "<h1>Not found</h1><p>There's nothing at this address.</p>");
    } catch (e) {
      if (e instanceof OAuthError) return json(res, e.status, { error: e.code, error_description: e.message }, e.status === 401 ? { "www-authenticate": "Basic" } : {});
      if (e instanceof HttpError) return rpcError(res, e.status, e.message);
      if (process.env.ALLWALLETS_DEBUG) console.error(e);
      rpcError(res, 500, "Something went wrong.");
    }
  };
}
