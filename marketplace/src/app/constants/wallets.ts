/**
 * The wallets the connect window offers. Taken from WalletConnect's wallet list (ids, app links,
 * extension ids) and kept here, so the site doesn't ask Reown for them. Icons are in
 * public/wallets/<id>.webp.
 */
export interface Wallet {
  id: string;
  name: string;
  /** Its browser extension's EIP-6963 id, to find it when it's installed */
  rdns?: string;
  /** Opens the app on a phone with a WalletConnect link: `${mobileLink}wc?uri=…` */
  mobileLink?: string;
  /** A web wallet, for wallets without an app link: `${webappLink}/wc?uri=…` */
  webappLink?: string;
  /** Flags it sets on window.ethereum in its own app browser, to know it there (walletInBrowser) */
  flags?: string[];
  /** WalletConnect Certified (its badge in WalletConnect's list) */
  certified?: boolean;
  /**
   * Its place in Search Wallet after our four, most used first: by Google Play installs (Dec 2026;
   * the app's, for wallets inside an exchange's app). Wallets with no Android app come last.
   * Ledger, Safe and Trezor are placed by hand after OKX: most of their use is on computers.
   */
  rank?: number;
}

/** Up front, in this order */
export const FEATURED_WALLETS: Wallet[] = [
  { id: 'rabby', name: 'Rabby', rdns: 'io.rabby', mobileLink: 'rabby://', flags: ['isRabby'] },
  { id: 'rainbow', name: 'Rainbow', rdns: 'me.rainbow', mobileLink: 'rainbow://', flags: ['isRainbow'] },
  // No flags: many wallets set isMetaMask too, so walletInBrowser only takes it when it's alone
  { id: 'metamask', name: 'MetaMask', rdns: 'io.metamask', mobileLink: 'metamask://', certified: true },
  // No WalletConnect: on a phone it opens the site in Phantom's own browser
  { id: 'phantom', name: 'Phantom', rdns: 'app.phantom', flags: ['isPhantom'] },
];

/**
 * Known wallets we detect when installed, in Search Wallet (phones) by rank among the rest of
 * WalletConnect's Ethereum wallets in public/wallets/directory.json (taken from its list in Dec 2026, with these, Coinbase and Trust
 * Wallet left out, and ones with no app or web link, gone from the app stores, shut down, or on a
 * chain that's gone). No Coinbase or Trust Wallet (the user's call).
 */
export const MORE_WALLETS: Wallet[] = [
  { id: 'okx-wallet', name: 'OKX Wallet', rank: 4, rdns: 'com.okex.wallet', mobileLink: 'okex://main', flags: ['isOkxWallet', 'isOKExWallet'], certified: true },
  { id: 'ledger-wallet', name: 'Ledger Wallet', rank: 5, mobileLink: 'ledgerlive://', certified: true },
  { id: 'safe', name: 'Safe', rank: 6, mobileLink: 'safe://', certified: true },
  { id: 'trezor-suite', name: 'Trezor Suite', rank: 7, mobileLink: 'https://connect.trezor.io/9/deeplink/', certified: true },
  { id: 'bitget-wallet', name: 'Bitget Wallet', rank: 10, rdns: 'com.bitget.web3', mobileLink: 'bitkeep://', flags: ['isBitKeep'], certified: true },
  { id: 'exodus', name: 'Exodus', rank: 22, mobileLink: 'exodus://', flags: ['isExodus'] },
  { id: 'crypto-com-onchain', name: 'Crypto.com Onchain', rank: 23, rdns: 'com.crypto.wallet', mobileLink: 'dfw://', certified: true },
  { id: 'gemini', name: 'Gemini', rank: 25, webappLink: 'https://keys.gemini.com', certified: true },
  { id: 'uniswap-wallet', name: 'Uniswap Wallet', rank: 36, mobileLink: 'uniswap://', certified: true },
  { id: 'imtoken', name: 'imToken', rank: 41, mobileLink: 'imtokenv2://', flags: ['isImToken'], certified: true },
  { id: 'zengo-wallet', name: 'Zengo', rank: 45, mobileLink: 'zengo://get.zengo.com/' },
  { id: '1inch-wallet', name: '1inch Wallet', rank: 56, mobileLink: 'oneinch://open/nobodywilleveruseit', flags: ['isOneInchIOSWallet', 'isOneInchAndroidWallet'], certified: true },
  { id: 'zerion', name: 'Zerion', rank: 63, rdns: 'io.zerion.wallet', mobileLink: 'zerion://', flags: ['isZerion'], certified: true },
  { id: 'robinhood-wallet', name: 'Robinhood Wallet', rank: 64, rdns: 'com.robinhood.wallet', mobileLink: 'robinhood-wallet://' },
  { id: 'backpack', name: 'Backpack', rank: 68, rdns: 'app.backpack', mobileLink: 'backpack://', flags: ['isBackpack'] },
  { id: 'argent', name: 'Argent', rank: 72, mobileLink: 'argent://app/' },
  { id: 'kraken-wallet', name: 'Kraken Wallet', rank: 78, rdns: 'com.kraken.wallet', mobileLink: 'krakenwallet://' },
  // Its app lists only Etherlink for WalletConnect; the extension does Ethereum
  { id: 'temple', name: 'Temple', rank: 147, rdns: 'com.templewallet', mobileLink: 'temple://' },
  { id: 'ambire', name: 'Ambire', rank: 220, rdns: 'com.ambire.wallet', mobileLink: 'ambire://' },
];

/**
 * Which of our wallets a wallet app's browser is, from the flags it sets on window.ethereum (for
 * browsers that don't announce themselves with EIP-6963). Unknown ones are left unnamed.
 */
export function walletInBrowser(ethereum: any): Wallet | undefined {
  if (!ethereum) return undefined;
  const flags = new Set<string>();
  try {
    for (const key in ethereum) {
      if (/^is[A-Z]/.test(key) && ethereum[key] === true) flags.add(key);
    }
  } catch {
    return undefined;
  }
  const flagged = [...FEATURED_WALLETS, ...MORE_WALLETS].find((w) => w.flags?.some((f) => flags.has(f)));
  if (flagged) return flagged;
  // MetaMask only when nothing else claims to be it (Brave, Trust, Coinbase… set isMetaMask too)
  if (flags.size === 1 && flags.has('isMetaMask')) return FEATURED_WALLETS.find((w) => w.id === 'metamask');
  return undefined;
}

/** A phone or tablet: wallets open as apps there, not as extensions or by QR code */
export function isPhone(): boolean {
  return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    // iPads ask for desktop sites, as a Mac with a touch screen
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

/** The link that opens a wallet's app (or web wallet) with a WalletConnect pairing */
export function walletConnectLink(wallet: Wallet, uri: string): { link: string; base: string } | null {
  const encoded = encodeURIComponent(uri);
  if (wallet.mobileLink) {
    let base = wallet.mobileLink;
    if (!/^https?:/i.test(base) && !base.includes('://')) base = `${base.replace(/[/:]/g, '')}://`;
    if (!base.endsWith('/')) base = `${base}/`;
    return { link: `${base}wc?uri=${encoded}`, base };
  }
  if (wallet.webappLink) {
    const base = wallet.webappLink.endsWith('/') ? wallet.webappLink : `${wallet.webappLink}/`;
    return { link: `${base}wc?uri=${encoded}`, base };
  }
  return null;
}

/** Phantom has no WalletConnect: this opens the page in its own browser, where it connects */
export function phantomBrowseLink(): string {
  const href = encodeURIComponent(location.href);
  const ref = encodeURIComponent(location.origin);
  return /Android/i.test(navigator.userAgent)
    ? `intent://browse/${href}?ref=${ref}#Intent;scheme=phantom;package=app.phantom;end`
    : `https://phantom.app/ul/browse/${href}?ref=${ref}`;
}
