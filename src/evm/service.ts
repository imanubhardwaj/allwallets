import { explain, type Explanation } from "./explain.ts";
import { NETWORKS, isAddress, isHash } from "./networks.ts";
import { previewMessage, previewTransaction, previewTypedData, typedDataSpenders, typedDataTokens, type Preview } from "./preview.ts";
import { RequestError, networkForChain, parseRequest } from "./request.ts";
import { ArchiveError, PendingError, fetchAddressKinds, fetchRawTx, fetchTokenMeta, fetchTokenMetaFor, simulate, txExists } from "./rpc.ts";

export class ExplainError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// Mined transactions are immutable, so results can be cached aggressively (bounded, FIFO eviction).
const cache = new Map<string, Explanation>();
const MAX = 1000;

const PROBE_TIMEOUT_MS = 4_000;

/** Find which network holds `hash`. Resolves on the first hit; slow/failed probes can't hold it up. */
function locate(ids: string[], hash: string): Promise<{ id: string | null; allFailed: boolean }> {
  return new Promise((resolve) => {
    let pending = ids.length;
    let failed = 0;
    let settled = false;
    const finish = (id: string | null) => {
      if (settled) return;
      if (id) { settled = true; resolve({ id, allFailed: false }); return; }
      if (--pending === 0) { settled = true; resolve({ id: null, allFailed: failed === ids.length }); }
    };
    for (const id of ids) {
      const timer = new Promise<boolean>((r) => setTimeout(() => r(false), PROBE_TIMEOUT_MS));
      Promise.race([txExists(id, hash), timer]).then((ok) => finish(ok ? id : null), () => { failed++; finish(null); });
    }
  });
}

export interface ExplainRequest { hash: string; network?: string; perspective?: string }

export async function explainTx(req: ExplainRequest): Promise<Explanation> {
  const hash = req.hash.trim().toLowerCase();
  if (!isHash(hash)) throw new ExplainError("invalid_hash", "hash must be a 0x-prefixed 32-byte transaction hash", 400);
  if (req.perspective && !isAddress(req.perspective)) throw new ExplainError("invalid_address", "perspective must be a 0x address", 400);
  if (req.network && req.network !== "auto" && !NETWORKS[req.network]) {
    throw new ExplainError("unsupported_network", `network must be one of: ${Object.keys(NETWORKS).join(", ")}`, 400);
  }

  // Find the network: use the given one, or probe all in parallel.
  let networkId = req.network && req.network !== "auto" ? req.network : null;
  let raw = null;
  try {
    if (networkId) {
      const key = `${networkId}:${hash}:${req.perspective?.toLowerCase() ?? ""}`;
      const hit = cache.get(key);
      if (hit) return hit;
      raw = await fetchRawTx(networkId, hash);
    } else {
      // One cheap call per network, racing: return as soon as any network has the tx.
      const { id, allFailed } = await locate(Object.keys(NETWORKS), hash);
      if (id) {
        networkId = id;
        const hit = cache.get(`${networkId}:${hash}:${req.perspective?.toLowerCase() ?? ""}`);
        if (hit) return hit;
        raw = await fetchRawTx(networkId, hash);
      } else if (allFailed) throw new ExplainError("rpc_error", "Could not reach any RPC endpoint; try again shortly.", 502);
    }
  } catch (e) {
    if (e instanceof ExplainError) throw e;
    if (e instanceof ArchiveError) throw new ExplainError("archive_required", `This transaction is older than what the configured ${NETWORKS[networkId ?? req.network ?? ""]?.name ?? "network"} RPC keeps. Set ${NETWORKS[networkId ?? req.network ?? ""]?.rpcEnv ?? "<NETWORK>_RPC_URL"} to an archive-capable endpoint.`, 502);
    if (e instanceof PendingError) throw new ExplainError("pending", "That transaction is still pending; try again once it's mined.", 409);
    const status = (e as { status?: number }).status;
    throw new ExplainError(status === 429 ? "rate_limited_upstream" : "rpc_error", status === 429 ? "The RPC provider is rate-limiting us; try again shortly." : "Could not fetch the transaction from the RPC.", 502);
  }
  if (!raw || !networkId) throw new ExplainError("not_found", `No transaction ${hash} found${req.network && req.network !== "auto" ? ` on ${NETWORKS[req.network].name}` : " on any supported network"}. Transactions older than a few weeks may require an archive-capable RPC (set <NETWORK>_RPC_URL).`, 404);

  const meta = await fetchTokenMeta(networkId, raw.logs).catch(() => ({}));
  const result = explain(raw, meta, req.perspective);
  const key = `${networkId}:${hash}:${req.perspective?.toLowerCase() ?? ""}`;
  if (cache.size >= MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, result);
  return result;
}

export interface PreviewRequest { request: unknown; from?: string; network?: string }

/** Explains a wallet request before it is signed. Nothing is ever sent to the network. */
export async function previewRequest(input: PreviewRequest): Promise<Preview> {
  const chosen = input.network && input.network !== "auto" ? input.network : null;
  if (chosen && !Object.hasOwn(NETWORKS, chosen)) throw new ExplainError("unsupported_network", `network must be one of: ${Object.keys(NETWORKS).join(", ")}`, 400);
  if (input.from && !isAddress(input.from)) throw new ExplainError("invalid_address", "from must be a 0x address", 400);
  try {
    const req = parseRequest(input.request);
    if (req.kind === "message") return previewMessage(req);

    const requested = req.chainId == null ? null : networkForChain(req.chainId);
    if (req.chainId != null && chosen && requested !== chosen) throw new ExplainError("network_mismatch", `The request is for chain ${req.chainId}, not ${NETWORKS[chosen].name}.`, 400);
    const network = requested ?? (req.chainId == null ? chosen : null);

    if (req.kind === "typed-data") {
      const [meta, kinds] = network
        ? await Promise.all([fetchTokenMetaFor(network, typedDataTokens(req.typed)), fetchAddressKinds(network, typedDataSpenders(req.typed))])
        : [{}, {}];
      return previewTypedData(network, input.from?.toLowerCase() ?? req.account, req.typed, meta, kinds);
    }

    if (!network) throw new ExplainError("missing_network", req.chainId == null ? "Choose a network: the request doesn't name one." : `Chain ${req.chainId} isn't supported.`, 400);
    const from = req.from ?? input.from?.toLowerCase();
    if (!from) throw new ExplainError("missing_from", "Add your wallet address: the request doesn't include one.", 400);
    if (req.from && input.from && req.from !== input.from.toLowerCase()) throw new ExplainError("from_mismatch", "The request is for a different wallet than the one you entered.", 400);
    let sim;
    try {
      sim = await simulate(network, from, req.calls);
    } catch (e) {
      const why = `${(e as { details?: string }).details ?? ""} ${(e as Error).message}`;
      if (/eth_simulateV1|method .*(not (exist|found|available|supported))/i.test(why) && (e as { code?: number }).code === -32601 || /does not exist\/is not available/i.test(why)) throw new ExplainError("cannot_simulate", `${NETWORKS[network].name}'s public node can't simulate transactions, so this has NOT been checked.`, 502);
      if (!/insufficient funds|insufficient balance/i.test(why)) throw e;
      sim = { block: 0n, gasUsed: 0n, gasPrice: null, logs: [], nativeTransfers: [], failure: { index: 0, reason: `the wallet doesn't have enough ${NETWORKS[network].nativeSymbol}` } };
    }
    const spenders = previewTransaction(network, from, req, sim, {}, {}).approvals.map((a) => a.spender.address);
    const [meta, kinds] = await Promise.all([
      fetchTokenMeta(network, sim.logs),
      fetchAddressKinds(network, [...spenders, ...req.calls.flatMap((c) => (c.to ? [c.to] : []))]),
    ]);
    return previewTransaction(network, from, req, sim, meta, kinds);
  } catch (e) {
    if (e instanceof ExplainError) throw e;
    if (e instanceof RequestError) throw new ExplainError("invalid_request", e.message, 400);
    if (process.env.ALLWALLETS_DEBUG) console.error(e);
    throw new ExplainError("rpc_error", "Couldn't simulate this right now, so it hasn't been checked. Try again shortly.", 502);
  }
}
