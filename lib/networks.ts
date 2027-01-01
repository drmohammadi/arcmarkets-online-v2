/**
 * The network registry — the one place that answers "which chain are we on, and
 * can we actually use it?"
 *
 * ── WHY THIS FILE IS SPLIT FROM `lib/indexer/networks.ts` ────────────────────
 * This module is CLIENT-SAFE: it is imported by components and hooks, so it may
 * only contain values that are safe to inline into the browser bundle. The
 * server-side twin (`lib/indexer/networks.ts`) adds `DATABASE_URL` /
 * `MAINNET_DATABASE_URL`, the indexer RPC and the start block.
 *
 * Keeping them apart is a security boundary, not tidiness. If connection strings
 * lived here, a single `import { … } from '@/lib/networks'` in a client component
 * would publish the production database credentials to every visitor, and nothing
 * in the type system would complain. Never add a secret to this file.
 *
 * ── WHY STATUS IS THREE-VALUED ───────────────────────────────────────────────
 * A boolean "enabled" cannot express the difference between *we have no RPC for
 * this chain* and *we have an RPC but have not deployed contracts there yet*.
 * Those need different copy and different operator action, and collapsing them
 * makes the UI blame a deployment problem on configuration. More importantly, a
 * two-state model invites the failure this whole feature exists to prevent:
 * treating "not ready" as "fall back to testnet", which would show testnet
 * markets and testnet addresses to someone who explicitly chose mainnet.
 *
 * NOTHING HERE EVER FALLS BACK TO ANOTHER NETWORK. `getNetwork('mainnet')`
 * returns mainnet with an honest status, or it returns mainnet with an honest
 * status. It never returns testnet.
 */

import type { Chain } from 'viem';
import { arcMainnet, arcTestnet } from './chains';
import { getDeployment, type Deployment } from './contracts';

/**
 * The network identifier used across the whole app — URL params, API query
 * strings, localStorage, server config lookups.
 *
 * A NAME rather than a chain id, because this is the value a browser is allowed
 * to send to our API. The server maps the name to a chain id and a database URL
 * out of its OWN configuration, so a caller can never point a request at an
 * arbitrary chain, and certainly never at an arbitrary database.
 */
export type NetworkKey = 'testnet' | 'mainnet';

/** Every known key, in display order. Testnet first — see `DEFAULT_NETWORK_KEY`. */
export const NETWORK_KEYS = ['testnet', 'mainnet'] as const;

/**
 * The network a fresh visitor gets, and the one a corrupt stored preference
 * resolves to.
 *
 * Testnet, because it is faucet-backed and costs nobody real money. Note the
 * distinction this file depends on: resolving an UNREADABLE preference to testnet
 * is a default, whereas serving testnet data to someone who has explicitly
 * selected mainnet would be a silent fallback. The first is fine. The second is
 * the bug.
 */
export const DEFAULT_NETWORK_KEY: NetworkKey = 'testnet';

/**
 * Whether a network can be used, and if not, why not.
 *
 *  - `unconfigured` — no usable RPC endpoint, or a nonsensical chain id. Nothing
 *    works; the chain cannot even be read.
 *  - `not-deployed` — the chain is reachable, but we have no contracts recorded
 *    for it in `lib/deployments/index.json`. Reads have nothing to read and
 *    writes have no address to call.
 *  - `ready` — reachable and deployed.
 */
export type NetworkStatus = 'ready' | 'not-deployed' | 'unconfigured';

export interface NetworkInfo {
  key: NetworkKey;
  /** The numeric chain id. Resolved from the chain object, never from a caller. */
  chainId: number;
  /** Full display name, e.g. for the selector menu. */
  label: string;
  /** Compact name for the header chip, where horizontal space is scarce. */
  shortLabel: string;
  chain: Chain;
  isTestnet: boolean;
  /** Null when this chain has no usable explorer, so callers omit the link. */
  explorerUrl: string | null;
  /** Null when nothing is deployed here. Addresses come from this and only this. */
  deployment: Deployment | null;
  status: NetworkStatus;
}

const CHAINS: Record<NetworkKey, Chain> = {
  testnet: arcTestnet,
  mainnet: arcMainnet,
};

const LABELS: Record<NetworkKey, { label: string; shortLabel: string }> = {
  testnet: { label: 'Arc Testnet', shortLabel: 'Testnet' },
  mainnet: { label: 'Arc Mainnet', shortLabel: 'Mainnet' },
};

/**
 * Narrow an untrusted string to a `NetworkKey`, or null.
 *
 * A strict allowlist over two literals — not a cast, not a regex, not
 * `as NetworkKey`. This is the single chokepoint through which every externally
 * supplied network value passes (API query strings, stored preferences, URL
 * params), so it is the one place that has to be right.
 *
 * Trimmed and lowercased because a query string and a localStorage round-trip
 * both acquire stray whitespace and casing in practice; anything else is
 * rejected outright rather than coerced.
 */
export function parseNetworkKey(raw: string | null | undefined): NetworkKey | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().toLowerCase();
  return (NETWORK_KEYS as readonly string[]).includes(normalized)
    ? (normalized as NetworkKey)
    : null;
}

/** The chain id for a key. Total, so callers never have to handle a null here. */
export function chainIdForNetwork(key: NetworkKey): number {
  return CHAINS[key].id;
}

/**
 * The key for a chain id, or null when the id is not one of ours.
 *
 * Used to answer "is the connected wallet on the selected network?" and to label
 * a wallet sitting on something unrelated. Returns null rather than a default,
 * because guessing would be exactly how a testnet address ends up in a mainnet
 * transaction.
 */
export function networkKeyForChainId(chainId: number): NetworkKey | null {
  for (const key of NETWORK_KEYS) {
    if (CHAINS[key].id === chainId) return key;
  }
  return null;
}

/**
 * A usable https explorer base for a chain, or null.
 *
 * Null rather than `''`, so a caller cannot build `https:///tx/0x…` and render a
 * link that goes nowhere. The old mainnet placeholder defaulted its explorer to
 * the empty string, which is precisely that bug waiting to happen.
 */
function explorerBase(chain: Chain): string | null {
  const url = chain.blockExplorers?.default?.url;
  if (typeof url !== 'string' || url.trim() === '') return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    return url.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** True when this chain has at least one usable RPC endpoint and a sane id. */
function isConfigured(chain: Chain): boolean {
  const http = chain.rpcUrls?.default?.http;
  return chain.id > 0 && Array.isArray(http) && http.length > 0;
}

/**
 * Everything the app needs to know about one network.
 *
 * Cheap and synchronous — it reads already-imported module state and a static
 * JSON import, with no I/O — so callers may treat it as a plain lookup and do
 * not need to memoize it.
 */
export function getNetwork(key: NetworkKey): NetworkInfo {
  const chain = CHAINS[key];
  const { label, shortLabel } = LABELS[key];
  const deployment = getDeployment(chain.id);

  const status: NetworkStatus = !isConfigured(chain)
    ? 'unconfigured'
    : deployment === null
      ? 'not-deployed'
      : 'ready';

  return {
    key,
    chainId: chain.id,
    label,
    shortLabel,
    chain,
    isTestnet: chain.testnet === true,
    explorerUrl: explorerBase(chain),
    deployment,
    status,
  };
}

/** Every network, in display order. The selector renders straight from this. */
export function getAllNetworks(): NetworkInfo[] {
  return NETWORK_KEYS.map((key) => getNetwork(key));
}

// ---------------------------------------------------------------------------
// API requests
// ---------------------------------------------------------------------------

/**
 * Append `network=<key>` to a same-origin API path, preserving any query string
 * it already has.
 *
 * Always sent, testnet included. The server treats an ABSENT parameter as
 * testnet for backward compatibility, but a client that relied on that would
 * silently read testnet the day the default changed. Naming the network on every
 * request keeps the client's intent explicit in the URL.
 *
 * Only the NAME goes over the wire — never a chain id, address or URL. See
 * `lib/api/network.ts` for why that boundary matters.
 */
export function withNetworkParam(path: string, key: NetworkKey): string {
  const hashAt = path.indexOf('#');
  const base = hashAt === -1 ? path : path.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : path.slice(hashAt);
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}network=${encodeURIComponent(key)}${hash}`;
}

/**
 * The persisted selection, parsed, or the default when it is absent or corrupt.
 *
 * A corrupt value resolving to testnet is a DEFAULT, not a fallback: the app has
 * to boot with something, and there is no user intent to honour. An explicit,
 * valid `'mainnet'` is returned as mainnet whatever its status — it is the UI's
 * job to render it as unavailable, never this function's job to swap it.
 */
export function resolveStoredNetwork(raw: string | null | undefined): NetworkKey {
  return parseNetworkKey(raw) ?? DEFAULT_NETWORK_KEY;
}

/**
 * A react-query `placeholderData` that keeps the previous result ONLY when it
 * belongs to the same chain.
 *
 * `placeholderData: (prev) => prev` keeps a populated page from blanking during
 * a refetch, which is what the shared queries want — but it hands over the
 * previous KEY's data, whatever that key was. Across a network switch that is
 * testnet markets rendered under a "Mainnet" label until mainnet loads, which is
 * exactly the cross-network display this feature forbids.
 *
 * Convention: the chain id is element 2 of every `['arc', <name>, chainId, …]`
 * key. A previous key with a different (or missing) chain id yields `undefined`,
 * so the query shows its loading state instead of another network's rows.
 */
export function sameChainPlaceholder(chainId: number) {
  return <T>(prev: T | undefined, prevQuery?: { queryKey: readonly unknown[] }): T | undefined =>
    prevQuery?.queryKey?.[2] === chainId ? prev : undefined;
}

// ---------------------------------------------------------------------------
// Explorer links
// ---------------------------------------------------------------------------

/** `0x` + 64 hex — a transaction hash. */
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
/** `0x` + 40 hex — an address. */
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

/**
 * A link to a transaction on this network's explorer, or null.
 *
 * The hash is SHAPE-CHECKED before interpolation. Transaction hashes reach us
 * from chain reads and from wallet responses, and this project's standing rule
 * is that chain-derived strings are untrusted until validated — a hash is no
 * exception just because it is usually well-formed.
 */
export function txUrl(key: NetworkKey, hash: string): string | null {
  const base = explorerBase(CHAINS[key]);
  if (base === null || !TX_HASH_RE.test(hash)) return null;
  return `${base}/tx/${hash}`;
}

/** A link to an address on this network's explorer, or null. Same rules as `txUrl`. */
export function addressUrl(key: NetworkKey, address: string): string | null {
  const base = explorerBase(CHAINS[key]);
  if (base === null || !ADDRESS_RE.test(address)) return null;
  return `${base}/address/${address}`;
}

// ---------------------------------------------------------------------------
// UI predicates
//
// These are plain functions rather than inline JSX conditions for one concrete
// reason: this project's test runner is Hardhat + Mocha with no React harness,
// so a condition written inline in a component is untestable, while the same
// condition here is covered by `contracts/test/NetworkUiPredicates.test.ts`.
// The requirements "faucet visible on testnet, hidden on mainnet" and "no
// transactions until mainnet is verified" are therefore enforced by tests.
// ---------------------------------------------------------------------------

/**
 * Whether to show the in-app faucet.
 *
 * Keyed on the COLLATERAL being MockUSDC, not on the chain being a testnet.
 * `MockUSDC.faucet()` mints 1000 USDC per address per day and exists only on our
 * mock token; real USDC has no such function, so offering the button anywhere
 * else produces a transaction that always reverts. Deriving it from
 * `deployment.isMockUSDC` means a future testnet deployed against real USDC also
 * correctly hides it, with no extra branch.
 *
 * Mainnet is false on every path: `isTestnet` is false, and its collateral is the
 * system USDC rather than a mock.
 */
export function shouldShowFaucet(net: NetworkInfo): boolean {
  return net.isTestnet && net.deployment?.isMockUSDC === true;
}

/**
 * Whether a transaction may be submitted on this network right now.
 *
 * BOTH conditions are load-bearing:
 *  - `status === 'ready'` — we have contract addresses to call. Without this a
 *    write would be built from a null deployment.
 *  - `walletChainId === net.chainId` — the wallet will sign for the chain it is
 *    actually on, not the one the UI is displaying. Without this, selecting
 *    mainnet while the wallet sits on testnet would submit mainnet-intended
 *    calldata, carrying mainnet addresses, to the testnet chain — or worse, the
 *    reverse. This is the structural guarantee behind "never send mainnet
 *    transactions using testnet contract addresses".
 *
 * `undefined` (no wallet connected) is false, not "assume the selected chain".
 */
export function canSubmitTx(net: NetworkInfo, walletChainId: number | undefined): boolean {
  if (net.status !== 'ready') return false;
  if (typeof walletChainId !== 'number') return false;
  return walletChainId === net.chainId;
}

/**
 * Why this network cannot be transacted on, or null when it can.
 *
 * Returned as copy rather than a code because every call site renders it
 * verbatim; keeping the wording here stops three components from inventing three
 * different explanations for the same state.
 */
export function unavailableReason(net: NetworkInfo): string | null {
  switch (net.status) {
    case 'unconfigured':
      return `${net.label} is not configured on this deployment.`;
    case 'not-deployed':
      return `No contracts are deployed on ${net.label} yet.`;
    case 'ready':
      return null;
  }
}
