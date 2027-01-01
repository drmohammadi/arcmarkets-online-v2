/**
 * Route-level network resolution — the one place a `?network=` value becomes
 * server configuration.
 *
 * Every API route that serves network-scoped data resolves its network through
 * `resolveRouteNetwork`. Duplicating this per route would let one route drift and
 * silently serve the wrong chain's data, which is the exact class of bug this
 * feature exists to prevent.
 *
 * ── WHAT THE CLIENT IS AND IS NOT ALLOWED TO SEND ────────────────────────────
 * The client sends a NAME — `testnet` or `mainnet`. It never sends a chain id, a
 * contract address, an RPC URL or a database URL. The name is resolved here,
 * against the server's own environment, into a chain id, an RPC and a database.
 *
 * That boundary is why `markets/flags`' previous comment ("chainId from server
 * config, never a query parameter") was right in spirit and is still honoured:
 * an attacker choosing an arbitrary chain id remains impossible, because the only
 * accepted inputs are two literals and the mapping is server-owned.
 *
 * ── THE THREE OUTCOMES ───────────────────────────────────────────────────────
 *  - ABSENT parameter      -> the default network (testnet), status 200 path.
 *  - UNRECOGNISED value    -> `400`. The caller made a mistake; say so.
 *  - KNOWN but UNAVAILABLE -> `503 { error: 'not-deployed' }`. We understand the
 *    request and cannot serve it yet. NEVER a fallback to another network.
 *
 * That last point is the load-bearing one. Returning testnet data to a request
 * that asked for mainnet would show mainnet-intending users a chain full of
 * testnet markets and testnet prices, with nothing on screen to indicate the
 * substitution.
 */

import { NextResponse } from 'next/server';
// Relative, not `@/`, like the rest of lib/indexer: the Hardhat test runner that
// covers this module (contracts/test/NetworkServer.test.ts) has no path aliases.
import {
  defaultNetworkKey,
  getServerNetworkConfig,
  isNetworkConfigured,
  parseNetworkParam,
  type ServerNetworkConfig,
} from '../indexer/networks';
import type { NetworkKey } from '../networks';

export interface RouteNetworkOk {
  ok: true;
  network: NetworkKey;
  config: ServerNetworkConfig;
}

export interface RouteNetworkError {
  ok: false;
  response: NextResponse;
}

export type RouteNetworkResult = RouteNetworkOk | RouteNetworkError;

/** No-store: a network's availability changes when an operator sets an env var. */
function errorResponse(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Read the network for a request, or build the error response that should be
 * returned instead.
 *
 * Usage:
 * ```ts
 * const resolved = resolveRouteNetwork(request);
 * if (!resolved.ok) return resolved.response;
 * const { config } = resolved;
 * ```
 */
export function resolveRouteNetwork(request: Request): RouteNetworkResult {
  const params = new URL(request.url).searchParams;
  const raw = params.get('network');

  /*
   * Distinguish ABSENT from UNRECOGNISED. `parseNetworkParam` returns null for
   * both, so the raw value is inspected here: an omitted parameter is a caller
   * using the default network (every existing client does this), while
   * `?network=ethereum` or `?network=5042` is a caller asking for something that
   * does not exist, and answering it with testnet data would be worse than
   * refusing.
   *
   * An empty string is treated as absent rather than as an error, because
   * `?network=` with no value is what an HTML form or a naive client produces
   * when a field is left blank, and that means "unspecified".
   */
  const isAbsent = raw === null || raw.trim() === '';
  const parsed = isAbsent ? defaultNetworkKey() : parseNetworkParam(raw);

  if (parsed === null) {
    return {
      ok: false,
      response: errorResponse(
        {
          error: 'unknown-network',
          message: 'network must be "testnet" or "mainnet"',
        },
        400
      ),
    };
  }

  if (!isNetworkConfigured(parsed)) {
    return {
      ok: false,
      response: errorResponse(
        {
          error: 'not-deployed',
          network: parsed,
          message: `${parsed} is not available on this deployment`,
        },
        503
      ),
    };
  }

  const config = getServerNetworkConfig(parsed);
  // `isNetworkConfigured` said yes, so a null here would mean the two disagree —
  // a bug in this module rather than a bad request. Fail loudly as a 503 rather
  // than dereferencing null.
  if (config === null) {
    return {
      ok: false,
      response: errorResponse({ error: 'not-deployed', network: parsed }, 503),
    };
  }

  return { ok: true, network: parsed, config };
}
