'use client';

import { useNetwork, useWalletChainMatch } from '@/lib/networkContext';
import { getNetwork, networkKeyForChainId, unavailableReason } from '@/lib/networks';

/**
 * Why a transaction cannot be sent on the selected network right now, with the
 * one action that fixes it when there is one.
 *
 * Renders NOTHING when a transaction can go ahead, and nothing when no wallet is
 * connected: every write surface already has its own "connect a wallet" state,
 * and stacking a second message on top would say the same thing twice.
 *
 * Two distinct blockers, never merged:
 *  - the network itself is unusable (`not-deployed` / `unconfigured`): no switch
 *    can help, so no button is offered;
 *  - the wallet is on a different chain: offer the switch. This is what keeps a
 *    mainnet-intended call from being signed on testnet, or the reverse.
 */
export function NetworkTxNotice({ className = '' }: { className?: string }) {
  const { network } = useNetwork();
  const { canTransact, isConnected, walletChainId, promptSwitch, switching, switchError } =
    useWalletChainMatch();

  if (!isConnected || canTransact) return null;

  const reason = unavailableReason(network);
  if (reason !== null) {
    return (
      <p
        role="status"
        className={`rounded-lg bg-surface-sunken px-3 py-2 text-2xs text-content-muted ${className}`}
      >
        {reason} Transactions are disabled.
      </p>
    );
  }

  const walletKey = walletChainId === undefined ? null : networkKeyForChainId(walletChainId);
  const walletLabel = walletKey ? getNetwork(walletKey).label : 'another network';

  return (
    <div role="alert" className={`rounded-lg bg-no-soft px-3 py-2 text-2xs text-no ${className}`}>
      <p>
        Your wallet is on {walletLabel}. Switch it to {network.label} to send this transaction.
      </p>
      <button
        type="button"
        onClick={promptSwitch}
        disabled={switching}
        className="mt-1.5 rounded-md border border-no px-2 py-1 font-semibold transition-opacity hover:opacity-80 disabled:opacity-50"
      >
        {switching ? 'Switching…' : `Switch to ${network.label}`}
      </button>
      {switchError && <p className="mt-1">{switchError}</p>}
    </div>
  );
}

/** The error a write handler shows if it is reached while blocked. */
export const NETWORK_BLOCKED_MESSAGE =
  'Your wallet is not on the selected network, or this network has no contracts yet.';
