import { afterEach } from "node:test";
type Handler = (url: URL, body: any) => unknown;
const real = globalThis.fetch;
/** Replaces the network. A handler returns JSON to answer with, or throws to be unreachable. */
export function network(handler: Handler, calls: string[] = []): string[] {
  globalThis.fetch = (async (input: any, init: any) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? input);
    const text = init?.body ?? (typeof input === "object" && "text" in input ? await input.text() : undefined);
    if (url.hostname === "127.0.0.1") return real(input, init);
    calls.push(url.href);
    return new Response(JSON.stringify(handler(url, text ? JSON.parse(text) : undefined)), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return calls;
}
afterEach(() => { globalThis.fetch = real; });
