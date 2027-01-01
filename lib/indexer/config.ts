/**
 * Server-only indexer configuration — THE ONE MODULE THAT READS `process.env`
 * FOR SERVER SECRETS.
 *
 * Nothing here is NEXT_PUBLIC_, so none of it reaches the browser bundle. Every
 * value has a safe default except the database URLs, which have no sensible
 * default — a missing database is a hard failure, not a degraded mode.
 *
 * Importing this module is ALWAYS safe: nothing is read from process.env at
 * module scope and `getIndexerConfig()` is never called here. `next build`
 * imports every route module, so a module-scope call would turn a missing env
 * var into a build failure instead of a request-time error.
 *
 * ── WHY THERE IS ONE CONFIG PER NETWORK ──────────────────────────────────────
 * `getIndexerConfig()` takes a `NetworkKey` and returns everything that differs
 * between testnet and mainnet: chain id, RPC, and the database URL. Policy that
 * decides *which* network a request means lives in `lib/indexer/networks.ts`;
 * this module only turns a key into values.
 *
 * The two networks use DIFFERENT DATABASE URL VARIABLES, and the mainnet one
 * never falls back to the testnet one. That is the whole point of the split:
 * writing mainnet events into the testnet database would corrupt both histories
 * and could not be undone by re-running anything, whereas refusing to start is
 * immediately fixable.
 */

import { DEFAULT_NETWORK_KEY, chainIdForNetwork, type NetworkKey } from '../networks';

export interface IndexerConfig {
  /** Which network these values describe. */
  key: NetworkKey;
  chainId: number;
  rpcUrl: string;
  confirmations: number;
  chunkBlocks: bigint;
  staleSeconds: number;
  trafficMaxBlocks: bigint;
  cronMaxBlocks: bigint;
  cronSecret: string | null;
  databaseUrl: string;
  /**
   * The block this network's indexing starts at, when it is set by configuration
   * rather than derived from the deployment record.
   *
   * `null` for testnet, whose floor legitimately comes from
   * `deployments[chainId].startBlock` — the factory's deployment block, which is
   * an exact bound because no event can predate it.
   *
   * NON-NULL for mainnet, and deliberately so. Mainnet starts from a chosen
   * recent block and does NOT backfill, per the project owner. That value cannot
   * be derived — it is a decision — so it is configuration. See
   * `MAINNET_INDEXER_START_BLOCK` and `lib/indexer/networks.ts` for the refusal
   * policy when it is absent.
   */
  startBlock: bigint | null;
}

/** Public Arc testnet endpoint, matching lib/chains.ts. */
const TESTNET_DEFAULT_RPC = 'https://rpc.testnet.arc.io';

/** Public Arc mainnet endpoint, verified live on 2026-10-15. Matching lib/chains.ts. */
const MAINNET_DEFAULT_RPC = 'https://rpc.blockdaemon.mainnet.arc.io';

/**
 * Chain id used when `MAINNET_INDEXER_CHAIN_ID` is unset.
 *
 * Derived from the CLIENT-SAFE registry rather than written out again, and that
 * is the point: the server must index the same chain the browser reads, or the
 * app serves history from one chain against markets fetched from another. Both
 * sides therefore resolve "mainnet" from the same source.
 *
 * Testnet keeps reading its own `INDEXER_CHAIN_ID` (default 5042002) instead, so
 * an operator who has already tuned that value sees no change.
 */
const MAINNET_CHAIN_ID = chainIdForNetwork('mainnet');

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

function bigEnv(name: string, fallback: bigint): bigint {
  const raw = process.env[name];
  if (!raw) return fallback;
  try {
    const v = BigInt(raw);
    return v > BigInt(0) ? v : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Validate a server-side RPC URL, or fall back to the public endpoint.
 *
 * https only, and no credentials in the URL. Unlike `lib/chains.ts`, a key here
 * is NOT published to the browser — this lane is server-only, so a credentialed
 * endpoint would be defensible in principle. It is still rejected, for a
 * different reason: this URL is logged in error text and reported by
 * `/api/indexer/status`, and a connection string with a key in it would leak
 * through those paths.
 */
function safeRpcUrl(raw: string | undefined, fallback: string): string {
  if (typeof raw !== 'string' || raw.trim() === '') return fallback;
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:') return fallback;
    if (url.username !== '' || url.password !== '') return fallback;
    return url.toString();
  } catch {
    return fallback;
  }
}

/**
 * The indexing start block for a network, or null when it comes from elsewhere.
 *
 * ONLY MAINNET READS THIS, and it deliberately has no default. See the refusal
 * policy in `lib/indexer/networks.ts`: an unset value stops the run rather than
 * silently defaulting, because the two plausible defaults are both wrong —
 * block 0 would begin a backfill the owner explicitly does not want, and the
 * deployment block is not yet known. Worse, `ensureIndexerState` REFUSES TO
 * RAISE `start_block` once written, so a wrong low guess cannot be corrected by
 * editing config later; it becomes permanent.
 */
function startBlockEnv(name: string): bigint | null {
  const raw = process.env[name];
  if (!raw) return null;
  try {
    const v = BigInt(raw.trim());
    return v >= BigInt(0) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Whether two connection strings point at the same DATABASE.
 *
 * Compares (host, port, database path-normalized) and deliberately IGNORES the
 * username, password and query string. That last part is the load-bearing bit:
 * Neon hands out the same database with different credentials — a `-pooler` host
 * vs a direct host, a rotated password, `sslmode=require` vs
 * `channel_binding=require` — and any of those differences would defeat a naive
 * `===`. The guard exists to stop chain-5042 rows landing in the testnet
 * database, and that hazard is about the DATABASE, not about how you logged in.
 *
 * The path is compared with trailing slashes stripped, because a copy-paste that
 * adds one is a realistic slip and Postgres does not treat the two as the same
 * database name — so leaving it out would let the guard pass on exactly the
 * mistake it is meant to catch.
 *
 * Falls back to a trimmed string comparison for a URL `URL` refuses outright,
 * which is the most that can be said about a malformed value.
 */
function sameDatabase(a: string, b: string): boolean {
  const key = (raw: string): string => {
    try {
      const url = new URL(raw);
      const path = url.pathname.replace(/\/+$/, '');
      const port = url.port === '' ? '' : `:${url.port}`;
      // Lowercased: hostnames are case-insensitive.
      return `${url.hostname.toLowerCase()}${port}${path}`;
    } catch {
      return raw.trim();
    }
  };
  return key(a) === key(b);
}

/**
 * `CRON_SECRET`, for authenticating a tick BEFORE any network is resolved.
 *
 * Deliberately callable without a `NetworkKey`. A cron tick must authenticate
 * first and resolve its network second: if network resolution came first, an
 * unauthenticated caller could tell which networks are configured by comparing
 * the 400/503 they got back. The secret is shared across networks because it
 * authenticates the CALLER, not the chain — one cron platform, one credential.
 */
export function getCronSecret(): string | null {
  return process.env.CRON_SECRET ?? null;
}

/**
 * Resolve every server-side value for one network.
 *
 * Throws when the network's database URL variable is unset. The message names the
 * exact variable, because the two failure modes here — "you forgot to set it" and
 * "you set the other network's" — are indistinguishable from a generic error and
 * have completely different fixes.
 */
export function getIndexerConfig(key: NetworkKey = DEFAULT_NETWORK_KEY): IndexerConfig {
  const isMainnet = key === 'mainnet';
  const databaseVar = isMainnet ? 'MAINNET_DATABASE_URL' : 'DATABASE_URL';

  const databaseUrl = (process.env[databaseVar] ?? '').trim();
  if (!databaseUrl) {
    throw new Error(
      `${databaseVar} is not set` +
        (isMainnet
          ? ' — mainnet indexing needs its own database, and this will NOT fall back to DATABASE_URL'
          : '')
    );
  }

  /*
   * The identity guard. A mainnet deployment whose MAINNET_DATABASE_URL was
   * copy-pasted from DATABASE_URL would write chain-5042 events, markets and
   * cursors into the live testnet database. Every table is keyed by
   * (chain_id, …), so the rows would not collide — which is exactly what makes
   * it dangerous: nothing would error, both histories would simply be interleaved
   * in one database, and the testnet charts would start showing a second chain's
   * prices.
   *
   * Only checked when DATABASE_URL is also set, so a deployment that runs mainnet
   * alone (no testnet URL at all) is not blocked by this.
   */
  if (isMainnet) {
    const testnetUrl = (process.env.DATABASE_URL ?? '').trim();
    if (testnetUrl && sameDatabase(testnetUrl, databaseUrl)) {
      throw new Error(
        'MAINNET_DATABASE_URL and DATABASE_URL point at the same database. ' +
          'Mainnet needs a SEPARATE database; refusing to start rather than ' +
          'writing chain-5042 data into the testnet database.'
      );
    }
  }

  return {
    key,
    chainId: isMainnet ? intEnv('MAINNET_INDEXER_CHAIN_ID', MAINNET_CHAIN_ID) : intEnv('INDEXER_CHAIN_ID', 5042002),
    rpcUrl: safeRpcUrl(
      isMainnet ? process.env.MAINNET_INDEXER_RPC_URL : process.env.INDEXER_RPC_URL,
      isMainnet ? MAINNET_DEFAULT_RPC : TESTNET_DEFAULT_RPC
    ),
    // Shared knobs below. These describe the SWEEP, not the chain: they are
    // bounded by what the RPC endpoint tolerates and by the platform's timeout,
    // so a second network inherits them rather than restating them. Nothing here
    // is chain-specific by nature — the per-chain `accepted_chunk` column
    // supersedes the chunk width at runtime anyway.
    confirmations: intEnv('INDEXER_CONFIRMATIONS', 12),
    chunkBlocks: bigEnv('INDEXER_CHUNK_BLOCKS', BigInt(250_000)),
    staleSeconds: intEnv('INDEXER_STALE_SECONDS', 120),
    trafficMaxBlocks: bigEnv('INDEXER_TRAFFIC_MAX_BLOCKS', BigInt(500_000)),
    cronMaxBlocks: bigEnv('INDEXER_CRON_MAX_BLOCKS', BigInt(4_000_000)),
    cronSecret: process.env.CRON_SECRET ?? null,
    databaseUrl,
    startBlock: isMainnet ? startBlockEnv('MAINNET_INDEXER_START_BLOCK') : null,
  };
}
