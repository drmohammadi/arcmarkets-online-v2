import { defineChain } from 'viem';

/**
 * Public Arc testnet endpoints.
 *
 * Always present as the LAST entry in the endpoint list, even when an override is
 * configured, so a private endpoint that is down, over quota or misconfigured
 * degrades to a working public one instead of bricking the app. See the fallback
 * transport in `lib/wagmi.tsx`.
 */
const ARC_TESTNET_HTTP = 'https://rpc.testnet.arc.io';
const ARC_TESTNET_WS = 'wss://rpc.testnet.arc.io';

/**
 * Public Arc MAINNET endpoint, explorer and chain id.
 *
 * All three were verified against the live chain on 2026-10-15 rather than taken
 * from documentation:
 *  - `eth_chainId` returned `0x13b2` = 5042.
 *  - the RPC answered `eth_blockNumber` and `eth_getBlockByNumber`.
 *  - the explorer is the one the project owner uses for this chain.
 *
 * Defaulted here, exactly as the testnet endpoint is, so the mainnet chain is
 * REGISTERED with wagmi even before any contract is deployed to it. That is
 * deliberate: `switchChain` cannot target a chain wagmi does not know, so a
 * selector offering "Arc Mainnet" needs the chain object to exist first. Whether
 * the app will actually TRANSACT on it is a separate question answered by
 * `lib/networks.ts`'s three-valued status, not by hiding the chain.
 */
const ARC_MAINNET_HTTP = 'https://rpc.blockdaemon.mainnet.arc.io';
const ARC_MAINNET_EXPLORER = 'https://arc.etherscan.io';
const ARC_MAINNET_CHAIN_ID = 5042;

/**
 * Validate an operator-supplied RPC URL, or return null.
 *
 * Deliberately strict about the scheme:
 *  - **https only** for the HTTP lane. A plaintext RPC would expose every call
 *    and every address a visitor reads to the network path, and a browser on an
 *    https page blocks the mixed-content request anyway — so `http://` is both
 *    unsafe and non-functional. Rejecting it beats shipping a site whose reads
 *    silently fail in production but work on localhost.
 *  - **wss only** for the websocket lane, for the same reasons.
 *
 * An unusable value returns null and the caller falls back to the public
 * endpoint, matching how every other env override in this app behaves: a bad
 * override degrades to the built-in default rather than producing a dead app.
 */
function safeRpcUrl(raw: string | undefined, scheme: 'https:' | 'wss:'): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== scheme) return null;
    // Reject credentials in the URL: they would be embedded in the client bundle
    // and sent to whatever host is named, which is never what an operator wants.
    if (url.username !== '' || url.password !== '') return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Optional private RPC for Arc testnet (Alchemy, Infura, a self-hosted node…).
 *
 * ── THIS VALUE IS PUBLIC ─────────────────────────────────────────────────────
 * `NEXT_PUBLIC_*` is inlined into the browser bundle at build time, so anything
 * here — including an API key in the path — is readable by every visitor. That is
 * unavoidable for a client-side dapp: the browser must reach an RPC directly.
 *
 * So treat a key placed here as published, not secret. Protect it at the
 * provider instead: restrict the app by allowed domain/origin in the provider's
 * dashboard, and keep a spend cap on it. If you need the key to stay genuinely
 * private, it has to move behind a server route that proxies the RPC — this
 * variable cannot do that.
 *
 * The public endpoint remains as a fallback either way.
 */
const testnetHttpOverride = safeRpcUrl(process.env.NEXT_PUBLIC_ARC_TESTNET_RPC_URL, 'https:');
const testnetWsOverride = safeRpcUrl(process.env.NEXT_PUBLIC_ARC_TESTNET_WS_URL, 'wss:');

/*
 * Endpoint preference order: override first, public second.
 *
 * The ORDER is the contract with `lib/wagmi.tsx`, which turns this list into a
 * viem `fallback` transport — entry 0 is tried first and later entries are used
 * only when it fails. Keeping the preference in the chain definition means the
 * transport and anything else reading `rpcUrls` can never disagree about which
 * endpoint is primary.
 *
 * An override equal to the public endpoint collapses to a single entry: listing
 * the same URL twice would make `fallback` "retry" a dead endpoint against
 * itself, which reads like redundancy while providing none.
 *
 * Both sides are compared in NORMALIZED form. `safeRpcUrl` returns
 * `URL.toString()`, which appends a root path — so the raw constant
 * `https://rpc.testnet.arc.io` and a validated override of the same host differ
 * by a trailing slash and a naive `===` would never match.
 */
function withFallback(override: string | null, publicUrl: string): [string, ...string[]] {
  if (override === null) return [publicUrl];
  const normalizedPublic = new URL(publicUrl).toString();
  return override === normalizedPublic ? [publicUrl] : [override, publicUrl];
}

const testnetHttp = withFallback(testnetHttpOverride, ARC_TESTNET_HTTP);
const testnetWs = withFallback(testnetWsOverride, ARC_TESTNET_WS);

/** True when a private testnet RPC is configured. Used only for diagnostics. */
export const hasTestnetRpcOverride = testnetHttpOverride !== null;

/**
 * Arc Testnet (Chain ID 5042002)
 * Circle's stablecoin L1. Native gas token is USDC (6 decimals, not 18).
 */
export const arcTestnet = defineChain({
  id: 5042002,
  name: 'Arc Testnet',
  nativeCurrency: {
    name: 'USDC',
    symbol: 'USDC',
    decimals: 6, // CRITICAL: Arc native gas is 6-decimal USDC, not 18-decimal ETH
  },
  rpcUrls: {
    default: {
      http: testnetHttp,
      webSocket: testnetWs,
    },
    public: {
      // `public` stays on the public endpoint by definition — it is what the
      // name means, and a wallet reading this key should not be handed someone's
      // rate-limited private quota.
      http: [ARC_TESTNET_HTTP],
      webSocket: [ARC_TESTNET_WS],
    },
  },
  blockExplorers: {
    default: {
      name: 'Arcscan',
      url: 'https://testnet.arcscan.app',
    },
  },
  testnet: true,
});

/**
 * Mainnet RPC, validated on the same terms as the testnet override and falling
 * back to the public endpoint the same way.
 *
 * Hoisted out of the chain definition so the mainnet GUARD below can test the
 * validated value rather than the raw env var. Gating on the raw string would
 * let a typo'd or `http://` URL count as "mainnet is configured" and enable a
 * chain whose transport cannot work.
 */
const mainnetHttpOverride = safeRpcUrl(process.env.NEXT_PUBLIC_ARC_MAINNET_RPC_URL, 'https:');
const mainnetHttp = withFallback(mainnetHttpOverride, ARC_MAINNET_HTTP);

/** True when a private mainnet RPC is configured. Used only for diagnostics. */
export const hasMainnetRpcOverride = mainnetHttpOverride !== null;

/**
 * The mainnet chain id: 5042 unless an operator overrides it.
 *
 * Verified live (`eth_chainId` = `0x13b2`), so the default is a fact rather than
 * a hope. The override survives only because a chain id is exactly the kind of
 * value that must be correctable without a code change.
 *
 * `|| ARC_MAINNET_CHAIN_ID` catches both `parseInt('')` → NaN and an explicit
 * `0`, either of which would otherwise register a chain id of 0.
 */
const mainnetChainId =
  parseInt(process.env.NEXT_PUBLIC_ARC_MAINNET_CHAIN_ID || '', 10) || ARC_MAINNET_CHAIN_ID;

/**
 * The mainnet explorer. Must never be the empty string: wagmi hands this to the
 * wallet when prompting the user to ADD an unknown chain, and an empty explorer
 * URL makes that prompt malformed.
 */
const mainnetExplorer =
  safeRpcUrl(process.env.NEXT_PUBLIC_ARC_MAINNET_EXPLORER_URL, 'https:') ?? ARC_MAINNET_EXPLORER;

/**
 * Arc Mainnet (Chain ID 5042) — the chain is LIVE as of 2026-10-15.
 *
 * ── WHY `decimals: 18` HERE AND `6` ON TESTNET ───────────────────────────────
 * This asymmetry looks like a bug and is not. Do not "fix" it without reading
 * this.
 *
 * On Arc, USDC is both the native token and the gas token, and the SAME balance
 * is exposed through two interfaces with different scales:
 *
 *   - native accounting (gas, `msg.value`, `eth_getBalance`) uses 18 decimals
 *   - the ERC-20 interface at 0x3600…0000 uses 6 decimals
 *
 * Verified by querying one address both ways at the same block:
 *   eth_getBalance  31812243007343086392084 / 1e18 = 31812.243007 USDC
 *   USDC.balanceOf  31812243007             / 1e6  = 31812.243007 USDC
 *
 * `nativeCurrency.decimals` describes the NATIVE lane, so 18 is correct. The
 * testnet entry above says 6, which is WRONG for the same reason — and the same
 * test against testnet confirms it is wrong there too. It is left alone on
 * purpose: this task's remit is to preserve existing testnet behaviour, and
 * changing it would alter every native balance and gas figure the wallet renders
 * for testnet users. Tracked as a separate defect.
 *
 * Nothing the app formats itself is affected either way: every in-app amount is
 * ERC-20 USDC at 6 decimals through `lib/format.ts`.
 */
export const arcMainnet = defineChain({
  id: mainnetChainId,
  name: 'Arc Mainnet',
  nativeCurrency: {
    name: 'USDC',
    symbol: 'USDC',
    decimals: 18, // native lane is 18dp on Arc; the ERC-20 lane is 6dp. See above.
  },
  rpcUrls: {
    default: {
      http: mainnetHttp,
    },
    public: {
      http: [ARC_MAINNET_HTTP],
    },
  },
  blockExplorers: {
    default: {
      name: 'Arcscan',
      url: mainnetExplorer,
    },
  },
  testnet: false,
});

/**
 * The chains wagmi is configured with.
 *
 * Mainnet is included whenever it has a usable RPC and a positive chain id —
 * which, now that both are defaulted from verified values, is normally always.
 * **Inclusion here is NOT a claim that the app can trade on it.** A chain must
 * be registered before `switchChain` can target it, so withholding it would make
 * the network selector unable to do its job. Deployment readiness is a separate,
 * three-valued question owned by `lib/networks.ts`; transactions are gated there.
 *
 * Testnet stays FIRST because `wagmiConfig.chains[0]` is what wagmi falls back to
 * for a disconnected visitor, and that fallback should be the funded, faucet-
 * backed chain rather than real money.
 */
export function getConfiguredChains() {
  const mainnetUsable = mainnetHttp.length > 0 && arcMainnet.id > 0;

  return mainnetUsable ? [arcTestnet, arcMainnet] : [arcTestnet];
}
