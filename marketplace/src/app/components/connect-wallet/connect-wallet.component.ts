import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, input, signal, untracked } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

import { Store } from '@ngrx/store';
import type { Connector } from '@wagmi/core';
import QRCode from 'qrcode';

import { GlobalState } from '@/models/global-state';
import { Web3Service } from '@/services/web3.service';
import * as appStateActions from '@/state/app/app-state.actions';

import {
  FEATURED_WALLETS,
  MORE_WALLETS,
  Wallet,
  isPhone,
  phantomBrowseLink,
  walletConnectLink,
  walletInBrowser,
} from '@/constants/wallets';

type View = 'list' | 'more' | 'scan' | 'phantom';

/** A button in the list: one of ours, or another wallet's extension that's installed */
interface WalletOption {
  wallet: Wallet;
  /** Its logo; or */
  icon: string;
  /** a one-colour icon, for wallets without a logo */
  glyph?: string;
  connector?: Connector;
}

/**
 * The connect window, in the menu panel: installed wallets and our four, then WalletConnect's QR
 * code (computers) or Search Wallet, the rest of our list and WalletConnect's (phones). Installed extensions connect directly; other wallets connect with
 * WalletConnect, by QR code on a computer or by opening their app on a phone.
 */
@Component({
  selector: 'app-connect-wallet',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './connect-wallet.component.html',
  styleUrls: ['./connect-wallet.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ConnectWalletComponent {

  /** The panel is open on this view */
  active = input(false);

  readonly phone = isPhone();

  view = signal<View>('list');
  private scanFrom: View = 'list';
  /** The wallet being scanned for (its name in the title), if one was picked */
  scanWallet = signal<Wallet | null>(null);
  search = signal('');
  error = signal<string | null>(null);
  copied = signal(false);
  /** A phone wallet picked before the pairing link was ready: opened when it is */
  private pendingWallet: Wallet | null = null;

  uri = this.web3Svc.walletConnectUri;

  /** Installed extensions by their EIP-6963 id */
  private installed = computed(() => new Map(
    this.web3Svc.injectedConnectors().map((c) => [c.id, c] as const)
  ));

  /**
   * A wallet app's own browser that doesn't announce itself (EIP-6963): its window.ethereum, and
   * which of our wallets it is if its flags say
   */
  private browser = computed<{ connector: Connector; wallet?: Wallet } | null>(() => {
    const installed = this.installed();
    const plain = installed.get('injected');
    const announced = [...installed.keys()].some((id) => id !== 'injected');
    const ethereum = (window as any).ethereum;
    if (!plain || announced || !ethereum) return null;
    return { connector: plain, wallet: walletInBrowser(ethereum) };
  });

  /**
   * Installed wallets first: our four that are installed (in their order), then other installed
   * ones (from More wallets, then ones not on our lists); then the rest of our four
   */
  options = computed<WalletOption[]>(() => {
    const installed = this.installed();
    const ours = [...FEATURED_WALLETS, ...MORE_WALLETS].map((w) => w.rdns);
    const featured = FEATURED_WALLETS.map((w) => this.option(w));
    const installedMore = MORE_WALLETS.map((w) => this.option(w)).filter((o) => o.connector);
    const others: WalletOption[] = [...installed.values()]
      .filter((c) => !ours.includes(c.id) && c.id !== 'injected')
      .map((c) => ({ wallet: { id: c.id, name: c.name }, icon: c.icon ?? '', glyph: '/buttons/wallet_24px.svg', connector: c }));
    // A wallet browser we don't know (ones we know are on their own buttons, by option())
    const browser = this.browser();
    if (browser && !browser.wallet) {
      others.push({ wallet: { id: 'injected', name: 'Browser wallet' }, icon: '', glyph: '/buttons/wallet_24px.svg', connector: browser.connector });
    }
    return [
      ...featured.filter((o) => o.connector),
      ...installedMore,
      ...others,
      ...featured.filter((o) => !o.connector),
    ];
  });

  /**
   * The rest of WalletConnect's Ethereum wallets, after ours in Search Wallet: from
   * public/wallets/directory.json, loaded when the panel first opens on a phone
   */
  private directory = signal<Wallet[]>([]);
  private directoryLoading = false;

  /**
   * Every wallet in Search Wallet: our four, then More wallets and the directory, most used first
   * (rank). The first page's wallets are here too, installed ones included, so a search finds any
   * of them.
   */
  private allWallets = computed(() => [
    ...FEATURED_WALLETS,
    ...[...MORE_WALLETS, ...this.directory()].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity)),
  ]);

  /** Search Wallet shows only WalletConnect Certified wallets */
  certifiedOnly = signal(false);
  /** Search Wallet's title: says so while only certified wallets are shown */
  moreTitle = computed(() => this.certifiedOnly() ? 'WalletConnect Certified' : 'All Wallets');

  /** Those behind Search Wallet (phones), narrowed by the search and the certified toggle */
  more = computed<WalletOption[]>(() => {
    const term = this.search().trim().toLowerCase();
    const certifiedOnly = this.certifiedOnly();
    return this.allWallets()
      .filter((w) => !certifiedOnly || w.certified)
      .filter((w) => !term || w.name.toLowerCase().includes(term))
      .map((w) => this.option(w));
  });

  /** As Reown shows it: down to the ten, with a plus (536 is 530+) */
  moreCount = computed(() => `${Math.floor(this.allWallets().length / 10) * 10}+`);
  readonly host = location.host;

  scanTitle = computed(() => this.scanWallet() ? `Scan with ${this.scanWallet()!.name}` : 'WalletConnect');

  /** The QR code's dark squares, as one SVG path, with a 4-square quiet zone */
  qr = computed(() => {
    const uri = this.uri();
    if (!uri) return null;
    const { modules } = QRCode.create(uri, { errorCorrectionLevel: 'M' });
    const size = modules.size;
    let d = '';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (modules.get(x, y)) d += `M${x + 4} ${y + 4}h1v1h-1z`;
      }
    }
    return { path: d, size: size + 8 };
  });

  constructor(
    private store: Store<GlobalState>,
    private web3Svc: Web3Service,
    destroyRef: DestroyRef,
  ) {
    // Opened: a pairing gets ready, so the QR code shows right away on a computer, and a tapped
    // wallet's app opens right away on a phone (iOS only opens apps straight from a tap).
    // Closed: back to the list, the pairing dropped.
    effect(() => {
      const active = this.active();
      untracked(() => {
        if (active) {
          if (this.phone) this.loadDirectory();
          this.error.set(null);
          this.failures = 0;
          this.pair();
        } else {
          this.view.set('list');
          this.search.set('');
          this.certifiedOnly.set(false);
          this.pendingWallet = null;
          this.openedApp = false;
          this.web3Svc.cancelWalletConnect();
        }
      });
    });

    // The link arrived for a wallet tapped before it was ready
    effect(() => {
      const uri = this.uri();
      if (uri && this.pendingWallet) {
        const wallet = this.pendingWallet;
        this.pendingWallet = null;
        untracked(() => this.openApp(wallet, uri));
      }
    });

    // Back on the page after a while (a phone put it to sleep, or the retries gave up): a fresh
    // pairing if the last one is gone, so a tap still opens a wallet straight away
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !this.active() || this.pairing) return;
      this.failures = 0;
      this.pair();
    };
    document.addEventListener('visibilitychange', onVisible);
    destroyRef.onDestroy(() => document.removeEventListener('visibilitychange', onVisible));
  }

  private loadDirectory(): void {
    if (this.directoryLoading || this.directory().length) return;
    this.directoryLoading = true;
    fetch('/wallets/directory.json')
      .then((res) => res.ok ? res.json() : Promise.reject(res.status))
      .then((wallets: Wallet[]) => this.directory.set(wallets))
      // Our own list still shows; tried again next time the panel opens
      .catch(() => undefined)
      .finally(() => { this.directoryLoading = false; });
  }

  private option(wallet: Wallet): WalletOption {
    return {
      wallet,
      icon: `/wallets/${wallet.id}.webp`,
      // Its extension, or the wallet browser this is
      connector: (wallet.rdns ? this.installed().get(wallet.rdns) : undefined)
        ?? (this.browser()?.wallet?.id === wallet.id ? this.browser()!.connector : undefined),
    };
  }

  async choose(option: WalletOption): Promise<void> {
    this.error.set(null);
    const { wallet, connector } = option;

    if (connector) {
      try {
        await this.web3Svc.connectInjected(connector);
        this.close();
      } catch (err: any) {
        this.error.set(this.message(err, wallet.name));
      }
      return;
    }

    if (this.phone) {
      if (wallet.id === 'phantom') {
        location.href = phantomBrowseLink();
        return;
      }
      const uri = this.uri();
      if (uri) this.openApp(wallet, uri);
      else {
        this.pendingWallet = wallet;
        this.pair();
      }
      return;
    }

    // A computer without the wallet's extension: its phone app scans the code. Phantom can't.
    if (wallet.id === 'phantom') {
      this.view.set('phantom');
      return;
    }
    this.openScan(wallet);
  }

  openScan(wallet: Wallet | null = null): void {
    this.error.set(null);
    this.failures = 0;
    this.scanWallet.set(wallet);
    // Back from the QR code goes to where it was opened (All Wallets has its own QR button)
    this.scanFrom = this.view() === 'more' ? 'more' : 'list';
    this.view.set('scan');
    // Normally ready since the panel opened; a new one if that one failed for good
    this.pair();
  }

  toggleCertified(): void {
    this.certifiedOnly.update((on) => !on);
  }

  back(): void {
    this.error.set(null);
    // The search stays, so you're back at the wallets you found
    this.view.set(this.view() === 'scan' ? this.scanFrom : 'list');
  }

  close(): void {
    this.store.dispatch(appStateActions.setMenuActive({ menuActive: false }));
  }

  async copyLink(): Promise<void> {
    const uri = this.uri();
    if (!uri) return;
    await navigator.clipboard.writeText(uri);
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 2000);
  }

  /** Pairings that failed in a row: retried a few times, then left for the user to try again */
  private failures = 0;
  /** A pairing is waiting (one at a time) */
  private pairing = false;
  /** A wallet's app was opened with the pairing: someone's waiting on it */
  private openedApp = false;

  /**
   * Waits for a wallet on a WalletConnect pairing. A refused or expired one is replaced (a used
   * code can't be scanned again), after a moment, while the panel is open. Pairings made ahead of
   * time fail quietly (they expire after 5 minutes, and phones drop an idle page's connection to
   * the relay): errors only show to someone waiting on one.
   */
  private pair(): void {
    if (this.pairing) return;
    this.pairing = true;
    this.web3Svc.startWalletConnect()
      .then(() => {
        this.failures = 0;
        this.close();
      })
      .catch((err) => {
        if (!this.active()) return;
        const waiting = this.view() === 'scan' || this.openedApp || !!this.pendingWallet;
        const message = this.message(err);
        if (message && waiting) this.error.set(message);
        this.openedApp = false;
        if (++this.failures > 3) return;
        setTimeout(() => {
          if (this.active()) this.pair();
        }, 1500);
      })
      .finally(() => { this.pairing = false; });
  }

  /** Opens a phone wallet's app with the pairing link; it comes back to the site once approved */
  private openApp(wallet: Wallet, uri: string): void {
    const link = walletConnectLink(wallet, uri);
    if (!link) return;
    this.openedApp = true;
    // WalletConnect reopens this app for every signature request after this
    localStorage.setItem('WALLETCONNECT_DEEPLINK_CHOICE', JSON.stringify({ href: link.base, name: wallet.name }));
    window.open(link.link, wallet.webappLink && !wallet.mobileLink ? '_blank' : '_self', 'noreferrer noopener');
  }

  private message(err: any, name?: string): string | null {
    const text = `${err?.shortMessage ?? err?.message ?? ''}`;
    if (/abort|cancel|reset|expired/i.test(text) && !/reject/i.test(text)) return null;
    if (/reject|denied/i.test(text)) return name ? `${name} declined the connection.` : 'The wallet declined the connection.';
    if (/already pending|already processing/i.test(text)) return `${name ?? 'Your wallet'} already has a request open: check it.`;
    // WalletConnect's relay server couldn't be reached or didn't answer
    if (/publish|relay|socket|network|timed? ?out|fetch/i.test(text)) return `Couldn't reach WalletConnect. Try again.`;
    return text ? `Couldn't connect${name ? ` ${name}` : ''}: ${text}` : `Couldn't connect.`;
  }
}
