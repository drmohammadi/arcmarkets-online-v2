'use client';

/**
 * The SELECTED network — app state, not wallet state.
 *
 * Before this existed every read did `useChainId()`, which is the connected
 * wallet's chain (or `wagmiConfig.chains[0]` when disconnected). That made the
 * wallet the only way to choose a network, so a disconnected visitor could never
 * browse mainnet, and a wallet hopping chains silently changed what the page
 * displayed. Now the header selector owns the choice; the wallet only has to
 * AGREE with it before a transaction is sent (`useWalletChainMatch`).
 *
 * ── PERSISTENCE ──────────────────────────────────────────────────────────────
 * `localStorage['arc-network-v1']`, read through `useSyncExternalStore` so that:
 *  - SSR and the first client render agree (both use the default), and React
 *    re-renders with the stored value straight after hydration, with no
 *    hydration-mismatch warning;
 *  - another tab changing the selection is picked up via the `storage` event.
 *
 * ── STALE DATA ON SWITCH ─────────────────────────────────────────────────────
 * `setNetwork` REMOVES every `['arc', …]` query rather than invalidating it.
 * Invalidation keeps the previous network's rows on screen while the refetch is
 * in flight, which for a key without a chain id would show testnet markets under
 * a "Mainnet" label. Keys that do carry a chain id are unreachable after the
 * switch anyway; removal makes the guarantee hold for the ones that do not.
 */

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAccount, useSwitchChain } from 'wagmi';
import {
  DEFAULT_NETWORK_KEY,
  canSubmitTx,
  getNetwork,
  resolveStoredNetwork,
  type NetworkInfo,
  type NetworkKey,
} from './networks';

const STORAGE_KEY = 'arc-network-v1';
/** Same-tab change signal; the `storage` event only fires in OTHER tabs. */
const CHANGE_EVENT = 'arc-network-change';

function readStored(): NetworkKey {
  if (memoryOverride !== null) return memoryOverride;
  try {
    return resolveStoredNetwork(window.localStorage.getItem(STORAGE_KEY));
  } catch {
    // Storage disabled (private mode, sandboxed iframe): default, not a crash.
    return DEFAULT_NETWORK_KEY;
  }
}

/**
 * Only set when localStorage refuses a write, so the selection still works for
 * the rest of the page's life. Module-level rather than React state because the
 * external-store snapshot (`readStored`) has to see it.
 */
let memoryOverride: NetworkKey | null = null;

function subscribe(onChange: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORAGE_KEY) onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE_EVENT, onChange);
  };
}

const getServerSnapshot = (): NetworkKey => DEFAULT_NETWORK_KEY;

interface NetworkContextValue {
  network: NetworkInfo;
  setNetwork: (key: NetworkKey) => void;
}

const NetworkContext = createContext<NetworkContextValue | null>(null);

export function NetworkProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const key = useSyncExternalStore(subscribe, readStored, getServerSnapshot);

  const setNetwork = useCallback(
    (next: NetworkKey) => {
      if (next === readStored()) return;
      try {
        window.localStorage.setItem(STORAGE_KEY, next);
        memoryOverride = null;
      } catch {
        // Not persisted. The in-memory switch still has to happen, so the change
        // event is dispatched regardless; the selection lasts until reload.
        memoryOverride = next;
      }
      queryClient.removeQueries({ queryKey: ['arc'] });
      window.dispatchEvent(new Event(CHANGE_EVENT));
    },
    [queryClient]
  );

  const value = useMemo<NetworkContextValue>(
    () => ({ network: getNetwork(key), setNetwork }),
    [key, setNetwork]
  );

  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

/**
 * The selected network and a setter.
 *
 * Throws outside the provider: that is a wiring bug (the provider mounts in
 * `lib/wagmi.tsx`'s `Providers`, which wraps every page), and silently answering
 * "testnet" would hide it until the day someone selected mainnet.
 */
export function useNetwork(): NetworkContextValue & {
  status: NetworkInfo['status'];
  chainId: number;
  deployment: NetworkInfo['deployment'];
} {
  const ctx = useContext(NetworkContext);
  if (ctx === null) throw new Error('useNetwork must be used inside <NetworkProvider>');
  return {
    ...ctx,
    status: ctx.network.status,
    chainId: ctx.network.chainId,
    deployment: ctx.network.deployment,
  };
}

/** The selected network's chain id. The drop-in replacement for `useChainId()`. */
export function useSelectedChainId(): number {
  return useNetwork().chainId;
}

/**
 * Whether the connected wallet is on the selected network, and a way to ask it
 * to move.
 *
 * `walletChainId` is the CONNECTOR's chain (`useAccount().chainId`), which may be
 * a chain we do not support at all — unlike `useChainId()`, which only ever
 * reports configured chains and would therefore hide exactly the mismatch this
 * exists to detect.
 *
 * `canTransact` is `canSubmitTx(network, walletChainId)`: deployed AND matching.
 * Every `writeContract` call site gates on it.
 */
export function useWalletChainMatch(): {
  matches: boolean;
  canTransact: boolean;
  isConnected: boolean;
  walletChainId: number | undefined;
  promptSwitch: () => void;
  switching: boolean;
  switchError: string | null;
} {
  const { network } = useNetwork();
  const { chainId: walletChainId, isConnected } = useAccount();
  const { switchChain, isPending, error } = useSwitchChain();

  const promptSwitch = useCallback(() => {
    switchChain(
      { chainId: network.chainId },
      {
        // Rejection or an unknown chain in the wallet: surfaced via `switchError`.
        // Never thrown into render.
        onError: () => undefined,
      }
    );
  }, [switchChain, network.chainId]);

  const matches = isConnected && walletChainId === network.chainId;

  return {
    matches,
    canTransact: canSubmitTx(network, isConnected ? walletChainId : undefined),
    isConnected,
    walletChainId: isConnected ? walletChainId : undefined,
    promptSwitch,
    switching: isPending,
    switchError: error ? shortSwitchError(error) : null,
  };
}

function shortSwitchError(err: Error): string {
  const msg = err.message || '';
  if (/reject|denied|cancel/i.test(msg)) return 'Network switch was cancelled in the wallet.';
  return 'The wallet could not switch networks. Switch manually in the wallet.';
}
