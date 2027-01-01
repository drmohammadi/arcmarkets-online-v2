'use client';

import { useAccount, useSwitchChain } from 'wagmi';
import { useNetwork } from '@/lib/networkContext';
import {
  chainIdForNetwork,
  getAllNetworks,
  parseNetworkKey,
  unavailableReason,
  type NetworkInfo,
} from '@/lib/networks';

/**
 * The header's network selector.
 *
 * A native `<select>`: keyboard, screen-reader and mobile behaviour come for
 * free, and the project avoids UI dependencies (see DEPENDENCIES.md).
 *
 * Selecting a network changes APP state first — every read follows at once,
 * connected or not — and then, if a wallet is connected on a different chain,
 * asks it to switch. A refused switch leaves the selection in place; writes stay
 * blocked by `canSubmitTx` and `NetworkTxNotice` explains why. The app never
 * follows the wallet the other way, because that would let a wallet quietly
 * change which network's prices a user is looking at.
 *
 * `unconfigured` networks are listed but disabled, so it is visible that the
 * option exists and is not usable here. `not-deployed` ones ARE selectable: the
 * chain is real and readable, and the app says plainly that nothing is deployed.
 */
export function NetworkSelector({ fullWidth = false }: { fullWidth?: boolean }) {
  const { network, setNetwork } = useNetwork();
  const { isConnected, chainId: walletChainId } = useAccount();
  const { switchChain } = useSwitchChain();
  const networks = getAllNetworks();

  function onChange(raw: string) {
    // The value comes from our own <option>s, but it still crosses the DOM, so
    // it goes through the same allowlist as every other network input.
    const key = parseNetworkKey(raw);
    if (key === null) return;
    setNetwork(key);

    const target = chainIdForNetwork(key);
    if (isConnected && walletChainId !== target) {
      // Rejection is normal (the user may only want to browse); the mismatch is
      // then reported where it matters, at the transaction.
      switchChain({ chainId: target }, { onError: () => undefined });
    }
  }

  return (
    <label className={fullWidth ? 'block w-full' : 'inline-flex'}>
      <span className="sr-only">Network</span>
      <select
        value={network.key}
        onChange={(e) => onChange(e.target.value)}
        title={network.label}
        className={`h-9 rounded-md border border-edge bg-surface px-2 text-xs font-medium text-content-muted transition-colors hover:text-content sm:h-8 ${
          fullWidth ? 'w-full' : ''
        } ${network.isTestnet ? '' : 'text-content'}`}
      >
        {networks.map((n) => (
          <option key={n.key} value={n.key} disabled={n.status === 'unconfigured'}>
            {optionLabel(n)}
          </option>
        ))}
      </select>
    </label>
  );
}

function optionLabel(n: NetworkInfo): string {
  switch (n.status) {
    case 'ready':
      return n.shortLabel;
    case 'not-deployed':
      return `${n.shortLabel} (not deployed)`;
    case 'unconfigured':
      return `${n.shortLabel} (unavailable)`;
  }
}

/**
 * A strip under the header when the selected network cannot be used.
 *
 * Without it, an undeployed mainnet renders as an empty market list, which reads
 * as "nobody has created a market" rather than "there is nothing here to read".
 */
export function NetworkStatusBanner() {
  const { network } = useNetwork();
  const reason = unavailableReason(network);
  if (reason === null) return null;
  return (
    <p role="status" className="border-t border-edge bg-surface-sunken px-4 py-1.5 text-center text-2xs text-content-muted">
      {reason} Markets, balances and trading will appear once it is.
    </p>
  );
}

/**
 * The footer's value disclaimer, which must follow the selected network.
 *
 * It used to state unconditionally that markets settle in test USDC with no
 * monetary value. On mainnet that sentence would be false in the most expensive
 * possible direction, so it is only shown on a testnet.
 */
export function NetworkDisclaimer() {
  const { network } = useNetwork();
  if (network.isTestnet) {
    return <p>Testnet build markets settle in test USDC and carry no monetary value.</p>;
  }
  return <p>{network.label}: markets settle in real USDC. Trade only what you can afford to lose.</p>;
}
