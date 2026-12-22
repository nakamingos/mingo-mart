import { createConnector, ProviderNotFoundError } from '@wagmi/core';
import UniversalProvider from '@walletconnect/universal-provider';
import { getAddress, numberToHex, SwitchChainError, UserRejectedRequestError } from 'viem';

/** What wallets may be asked to do: the signing and wallet methods wagmi and the site use */
const METHODS = [
  'eth_accounts',
  'eth_requestAccounts',
  'eth_sendRawTransaction',
  'eth_sign',
  'eth_signTransaction',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
  'eth_sendTransaction',
  'personal_sign',
  'wallet_switchEthereumChain',
  'wallet_addEthereumChain',
  'wallet_getPermissions',
  'wallet_requestPermissions',
  'wallet_watchAsset',
  'wallet_getCapabilities',
  'wallet_sendCalls',
  'wallet_getCallsStatus',
];

export interface WalletConnectParameters {
  projectId: string;
  metadata: { name: string; description: string; url: string; icons: string[] };
  /** RPC per chain id, for the reads WalletConnect makes itself */
  rpcUrls: Record<number, string>;
}

/**
 * WalletConnect for wagmi on WalletConnect's own provider, with no modal: the site shows the
 * pairing link itself (a QR code, or a phone wallet's app link). The link arrives as a
 * 'display_uri' message on the connector's emitter while connect() waits for the wallet.
 */
export function walletConnect(parameters: WalletConnectParameters) {
  let provider_: UniversalProvider | undefined;
  let providerPromise: Promise<UniversalProvider> | undefined;

  let accountsChanged: ((accounts: string[]) => void) | undefined;
  let chainChanged: ((chain: string) => void) | undefined;
  let sessionDelete: (() => void) | undefined;
  let disconnect: (() => void) | undefined;
  let displayUri: ((uri: string) => void) | undefined;

  /** The pairing link a connect() is waiting on, and how to stop that wait */
  let pendingUri: string | undefined;

  /**
   * Back on the page after a wallet's app (a phone sleeps a page's connection to WalletConnect's
   * relay while it's in the background): a fresh connection straight away, so the wallet's answer
   * (a connection, a signature) comes in now rather than when WalletConnect notices on its own
   */
  const reconnectOnReturn = (provider: UniversalProvider) => {
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now();
        return;
      }
      const waiting = !!pendingUri || !!provider.session;
      if (!waiting || Date.now() - hiddenAt < 1000) return;
      provider.client.core.relayer.restartTransport().catch(() => undefined);
    });
  };
  let rejectPending: ((error: Error) => void) | undefined;

  return createConnector<UniversalProvider, { cancelPairing(): Promise<void> }>((config) => {
    const getProvider = async (): Promise<UniversalProvider> => {
      if (provider_) return provider_;
      providerPromise ??= UniversalProvider.init({
        projectId: parameters.projectId,
        metadata: parameters.metadata,
        disableProviderPing: true,
        // No usage events to WalletConnect (pulse.walletconnect.org)
        telemetryEnabled: false,
      }).then((provider) => {
        provider.events.setMaxListeners(Number.POSITIVE_INFINITY);
        provider_ = provider;
        reconnectOnReturn(provider);
        return provider;
      });
      return providerPromise;
    };

    const removeListeners = (provider?: UniversalProvider) => {
      if (!provider) return;
      if (accountsChanged) provider.removeListener('accountsChanged', accountsChanged);
      if (chainChanged) provider.removeListener('chainChanged', chainChanged);
      if (disconnect) provider.removeListener('disconnect', disconnect);
      if (sessionDelete) provider.removeListener('session_delete', sessionDelete);
      if (displayUri) provider.removeListener('display_uri', displayUri);
      accountsChanged = chainChanged = disconnect = sessionDelete = displayUri = undefined;
    };

    const onDisconnect = async () => {
      config.emitter.emit('disconnect');
      removeListeners(await getProvider());
    };
    const onAccountsChanged = (accounts: string[]) => {
      if (accounts.length === 0) onDisconnect();
      else config.emitter.emit('change', { accounts: accounts.map((a) => getAddress(a)) });
    };
    const onChainChanged = (chain: string) => config.emitter.emit('change', { chainId: Number(chain) });
    const onDisplayUri = (uri: string) => {
      pendingUri = uri;
      config.emitter.emit('message', { type: 'display_uri', data: uri });
    };
    const onSessionDelete = () => { onDisconnect(); };

    return {
      id: 'walletConnect',
      name: 'WalletConnect',
      type: 'walletConnect',

      async setup() {
        const provider = await this.getProvider().catch(() => null);
        if (!provider) return;
        if (!sessionDelete) {
          sessionDelete = onSessionDelete;
          provider.on('session_delete', sessionDelete);
        }
      },

      async connect(params: { chainId?: number; isReconnecting?: boolean } = {}): Promise<any> {
        try {
          const provider = await this.getProvider();
          if (!provider) throw new ProviderNotFoundError();

          if (!displayUri) {
            displayUri = onDisplayUri;
            provider.on('display_uri', displayUri);
          }

          if (!provider.session) {
            const chains = config.chains.map((chain) => `eip155:${chain.id}`);
            // cancelPairing() ends the wait (WalletConnect's own abort is a no-op now)
            const cancelled = new Promise<never>((_, reject) => { rejectPending = reject; });
            const connecting = provider.connect({
              optionalNamespaces: {
                eip155: {
                  methods: METHODS,
                  events: ['accountsChanged', 'chainChanged'],
                  chains,
                  rpcMap: Object.fromEntries(
                    Object.entries(parameters.rpcUrls).map(([id, url]) => [`eip155:${id}`, url])
                  ),
                },
              },
            });
            try {
              await Promise.race([connecting, cancelled]);
            } finally {
              pendingUri = rejectPending = undefined;
            }
          }

          const accounts = await this.getAccounts();
          const sessionChains = provider.session?.namespaces?.['eip155']?.chains ?? [];
          const wanted = params.chainId ?? config.chains[0].id;
          const chainId = sessionChains.some((c) => Number(c.split(':')[1]) === wanted)
            ? wanted
            : Number(sessionChains[0]?.split(':')[1] ?? wanted);
          provider.setDefaultChain(`eip155:${chainId}`);

          if (displayUri) {
            provider.removeListener('display_uri', displayUri);
            displayUri = undefined;
          }
          if (!accountsChanged) {
            accountsChanged = onAccountsChanged;
            provider.on('accountsChanged', accountsChanged);
          }
          if (!chainChanged) {
            chainChanged = onChainChanged;
            provider.on('chainChanged', chainChanged);
          }
          if (!disconnect) {
            disconnect = onDisconnect;
            provider.on('disconnect', disconnect);
          }
          if (!sessionDelete) {
            sessionDelete = onSessionDelete;
            provider.on('session_delete', sessionDelete);
          }

          return { accounts, chainId };
        } catch (error: any) {
          if (/(user rejected|connection request reset)/i.test(error?.message)) {
            throw new UserRejectedRequestError(error);
          }
          throw error;
        }
      },

      /**
       * Stops waiting for a wallet on the current pairing and deletes the pairing, so its code or
       * link no longer works
       */
      async cancelPairing() {
        const uri = pendingUri;
        const reject = rejectPending;
        pendingUri = rejectPending = undefined;
        reject?.(new Error('Connection request cancelled'));
        // wc:<topic>@2?…
        const topic = uri?.match(/^wc:([^@]+)@/)?.[1];
        if (topic && provider_) await provider_.client.core.pairing.disconnect({ topic }).catch(() => undefined);
      },

      async disconnect() {
        const provider = await this.getProvider();
        try {
          await provider?.disconnect();
        } catch (error: any) {
          if (!/No matching key/i.test(error?.message)) throw error;
        } finally {
          removeListeners(provider);
        }
      },

      async getAccounts() {
        const provider = await this.getProvider();
        const accounts = provider?.session?.namespaces?.['eip155']?.accounts ?? [];
        // eip155:<chain>:<address>, once per chain: one of each address
        return [...new Set(accounts.map((account) => getAddress(account.split(':')[2])))];
      },

      getProvider,

      async getChainId() {
        const provider = await this.getProvider();
        const chain = provider.session?.namespaces?.['eip155']?.chains?.[0];
        return chain ? Number(chain.split(':')[1]) : config.chains[0].id;
      },

      async isAuthorized() {
        try {
          return (await this.getAccounts()).length > 0;
        } catch {
          return false;
        }
      },

      async switchChain({ chainId }) {
        const chain = config.chains.find((c) => c.id === chainId);
        if (!chain) throw new SwitchChainError(new Error('Chain not configured'));
        const provider = await this.getProvider();
        try {
          await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: numberToHex(chainId) }] });
          provider.setDefaultChain(`eip155:${chainId}`);
          config.emitter.emit('change', { chainId });
          return chain;
        } catch (error: any) {
          if (/user rejected/i.test(error?.message)) throw new UserRejectedRequestError(error);
          throw new SwitchChainError(error);
        }
      },

      onAccountsChanged,
      onChainChanged,
      onDisconnect,
    };
  });
}
