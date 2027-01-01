/**
 * Server-side network availability — which networks this deployment can actually
 * serve, and why not when it cannot.
 *
 * `lib/indexer/config.ts` turns a key into values and throws when one is missing.
 * This module answers the question ABOVE that: "is this network usable here at
 * all?" — a question whose honest answer is often "no, and that is expected".
 *
 * ── THE ONE ASYMMETRY TO UNDERSTAND BEFORE EDITING ───────────────────────────
 * `getServerNetworkConfig('testnet')` THROWS when `DATABASE_URL` is unset.
 * `getServerNetworkConfig('mainnet')` RETURNS NULL when `MAINNET_DATABASE_URL`
 * is unset.
 *
 * That is not an oversight, and the two must not be unified:
 *
 *  - Testnet is this deployment's PRIMARY network. It is live, it holds the real
 *    data, and every existing route depends on it. A missing `DATABASE_URL` there
 *    is a misconfigured deployment — a bug — and failing loudly is correct.
 *
 *  - Mainnet is not yet deployed. "No mainnet database" is the EXPECTED state on
 *    every day until the owner creates one. Throwing would make that ordinary
 *    state indistinguishable from a broken deployment, and would turn a
 *    correctly-configured testnet app into one whose mainnet endpoints 500.
 *
 * So mainnet reports its unavailability as a value, and route handlers translate
 * it into `503 { error: 'not-deployed' }`. NEVER into testnet data.
 */

import {
  DEFAULT_NETWORK_KEY,
  getNetwork,
  parseNetworkKey,
  type NetworkInfo,
  type NetworkKey,
} from '../networks';
import { getIndexerConfig, type IndexerConfig } from './config';

export interface ServerNetworkConfig {
  key: NetworkKey;
  /** The client-safe view: chain, explorer, deployment, three-valued status. */
  net: NetworkInfo;
  chainId: number;
  /** Server-only RPC. Never exposed to the browser. */
  rpcUrl: string;
  /** Server-only. NEVER a `NEXT_PUBLIC_*` value, and never sent to a client. */
  databaseUrl: string;
  /**
   * The configured indexing start block, or null when it is derived from the
   * deployment record (testnet) or has not been configured yet (mainnet).
   */
  startBlock: bigint | null;
  /**
   * The full resolved indexer config.
   *
   * Kept whole rather than flattened because the routes genuinely need the sweep
   * knobs — `trafficMaxBlocks` bounds the background catch-up a read triggers,
   * `staleSeconds` decides whether to trigger one at all, and `cronMaxBlocks`
   * bounds a tick. Re-listing those fields here would mean a field added to
   * `IndexerConfig` is silently invisible to routes, and the compiler would not
   * say so because nothing referenced it yet.
   */
  indexer: IndexerConfig;
}

/**
 * Whether a network's database is configured on this deployment.
 *
 * Reads only the presence of the variable — it never opens a connection, so it is
 * safe on a request path and safe to call during classification of an error.
 */
export function isNetworkConfigured(key: NetworkKey): boolean {
  if (key === 'mainnet') return (process.env.MAINNET_DATABASE_URL ?? '').trim() !== '';
  return (process.env.DATABASE_URL ?? '').trim() !== '';
}

/**
 * The server config for a network, or null when it is a network we do not serve.
 *
 * Null means "not configured on this deployment" — callers must render that as an
 * unavailable state. It never means "use a different network instead".
 *
 * Testnet still throws on a missing `DATABASE_URL`; see the header.
 */
export function getServerNetworkConfig(key: NetworkKey): ServerNetworkConfig | null {
  if (!isNetworkConfigured(key)) return null;

  // Importing `./config` at module scope is safe: it reads nothing from
  // process.env until `getIndexerConfig` is called, which happens only here.
  const config = getIndexerConfig(key);

  return {
    key,
    net: getNetwork(key),
    chainId: config.chainId,
    rpcUrl: config.rpcUrl,
    databaseUrl: config.databaseUrl,
    startBlock: config.startBlock,
    indexer: config,
  };
}

/**
 * Parse an untrusted `?network=` value into a key, or null when it is not one.
 *
 * `null` input means the parameter was ABSENT, which callers treat as the default
 * network — that is a different case from an unrecognised value, which is a `400`.
 * Both are expressed here as null and distinguished by the caller inspecting its
 * own input, because the distinction is about the request, not about the registry.
 */
export function parseNetworkParam(raw: string | null | undefined): NetworkKey | null {
  return parseNetworkKey(raw);
}

/** The key to use when a request names no network. */
export function defaultNetworkKey(): NetworkKey {
  return DEFAULT_NETWORK_KEY;
}

/**
 * Every network with a database configured here, in display order.
 *
 * The cron tick iterates this, so a network the deployment cannot serve is
 * skipped rather than failed — see `getServerNetworkConfig`'s header.
 */
export function configuredNetworkKeys(): NetworkKey[] {
  const keys: NetworkKey[] = ['testnet', 'mainnet'];
  return keys.filter((key) => isNetworkConfigured(key));
}

/**
 * The start block to index from, or a refusal.
 *
 * Mainnet requires `MAINNET_INDEXER_START_BLOCK` to be set, and this throws when
 * it is not. There is deliberately NO fallback:
 *
 *  - Block 0 would begin a full backfill, which the owner explicitly does not
 *    want, and on a chain already past 26M blocks it would blow every per-run cap
 *    for weeks while showing nothing.
 *  - The deployment block is not a safe guess either: it is unknown before the
 *    deploy, and `ensureIndexerState` REFUSES TO RAISE `start_block` once written,
 *    so a wrong low value becomes permanent and can only be fixed by resetting
 *    the cursor and re-indexing.
 *
 * Failing here costs one configuration edit. Guessing costs a corrupted cursor.
 */
export function requiredStartBlock(config: ServerNetworkConfig): bigint {
  if (config.startBlock !== null) return config.startBlock;

  if (config.key === 'mainnet') {
    throw new Error(
      'MAINNET_INDEXER_START_BLOCK is not set. Mainnet indexing begins from a ' +
        'chosen recent block and does not backfill, so this must be configured ' +
        'explicitly — it is not derived from the deployment record.'
    );
  }

  // Testnet's floor comes from `deployments[chainId].startBlock` (the factory's
  // deploy block), resolved by `deploymentSettings()` in run.ts. Returning null
  // here would be a lie, so signal "not configured here" as 0 and let the caller
  // decide — in practice nothing calls this for testnet.
  return BigInt(0);
}
