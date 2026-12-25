import { createHash, timingSafeEqual } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createServer } from "./server.ts";
import type { Wallet } from "./wallets.ts";

const MAX_BODY = 1_000_000;
const digest = (s: string) => createHash("sha256").update(s).digest();
export const sameText = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));
export class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

export async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, "Request too large."); chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}
export function rpcError(res: ServerResponse, status: number, message: string, headers: Record<string, string> = {}): void {
  if (!res.headersSent) res.writeHead(status, { "content-type": "application/json", ...(status === 413 && { connection: "close" }), ...headers });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message } }));
}

/** Answers one MCP request. The caller has already checked who is asking. */
export async function handleMcp(req: IncomingMessage, res: ServerResponse, load?: () => Promise<Wallet[]>): Promise<void> {
  if (req.method !== "POST") { req.resume(); return rpcError(res, 405, "Use POST.", { allow: "POST" }); }
  let body: unknown;
  const text = await readBody(req);
  try { body = JSON.parse(text); } catch { return rpcError(res, 400, "That isn't valid JSON."); }
  const server = createServer(load), transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => { void transport.close(); void server.close(); });
  await server.connect(transport as Parameters<typeof server.connect>[0]);
  await transport.handleRequest(req, res, body);
}

/** The same tools over HTTP. Every request needs the token: the answers link your wallets to each other. */
export function webServer(token: string): Server {
  if (token.length < 32) throw new Error("The access token must have at least 32 characters.");
  return createHttpServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url ?? "/", "http://localhost");
      if (pathname === "/health") { res.writeHead(200, { "content-type": "text/plain" }); return void res.end("ok"); }
      if (pathname !== "/mcp") return rpcError(res, 404, "Not found.");
      if (!sameText(req.headers.authorization ?? "", `Bearer ${token}`)) { req.resume(); return rpcError(res, 401, "Missing or wrong access token.", { "www-authenticate": "Bearer" }); }
      await handleMcp(req, res);
    } catch (e) {
      if (e instanceof HttpError) return rpcError(res, e.status, e.message);
      if (process.env.ALLWALLETS_DEBUG) console.error(e);
      rpcError(res, 500, "Something went wrong.");
    }
  });
}
