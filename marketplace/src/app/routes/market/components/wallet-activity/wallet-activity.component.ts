import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, NgZone, OnDestroy, computed, input, signal } from '@angular/core';
import { DatePipe, NgTemplateOutlet } from '@angular/common';
import { takeUntilDestroyed, toObservable, toSignal } from '@angular/core/rxjs-interop';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { EMPTY, Observable, Subject, catchError, concat, defer, exhaustMap, map, merge, switchMap, tap } from 'rxjs';
import { zeroAddress } from 'viem';

import { LazyImageModule } from '@/modules/lazy-image.module';

import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';
import { ActivityGroup, visibleActivity } from '@/components/recent-activity/activity-groups';
import { ArtworkContrastDirective } from '@/directives/artwork-contrast.directive';
import { InViewDirective } from '@/directives/in-view.directive';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { normalizeDefaultBackground } from '@/constants/background-color';
import { Collection } from '@/models/data.state';
import { Event } from '@/models/db';
import { EventType, GlobalState } from '@/models/global-state';
import { COLLECTION_ACTIVITY_DEFAULT, COLLECTION_ACTIVITY_FILTERS, WalletEvent, WalletEventKind } from '@/models/wallet-activity';
import { DataService } from '@/services/data.service';
import { GridDisplayService } from '@/services/grid-display.service';
import { MarketViewService } from '@/services/market-view.service';
import { formatWei, formatWeiUsd } from '@/utils/format-numbers';
import { formatShortAgo, formatShortDate } from '@/utils/format-time';

import { selectIsMobile } from '@/state/app/app-state.selectors';
import * as dataStateSelectors from '@/state/data/data-state.selectors';

import { environment } from '@environments/environment';

const PAGE_SIZE = 100;
/** The last loaded events, held back while there are more: a bundle's could go on past them */
const HELD_BACK = 25;

/** A row: an event, or a bundle's events of one kind */
interface ActivityRow extends ActivityGroup {
  event: WalletEvent;
}

/**
 * An Owned page's Activity: everything its wallet did, or had done to it, in the page's
 * collection(s), newest first. Or without a wallet, a For Sale or All page's: everything that
 * happened to its collection's items. The item tables' columns and layouts, in the colours of the item
 * page's Transaction History.
 */
@Component({
  selector: 'app-wallet-activity',
  standalone: true,
  imports: [
    DatePipe,
    NgTemplateOutlet,
    RouterModule,
    LazyImageModule,

    AddressVenueLogoComponent,
    VenueLogoComponent,
    ArtworkContrastDirective,
    InViewDirective,
    WalletAddressDirective,
  ],
  templateUrl: './wallet-activity.component.html',
  styleUrls: ['./wallet-activity.component.scss'],
  host: { '[attr.data-display]': 'gridDisplay.activityDisplay()' },
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class WalletActivityComponent implements AfterViewInit, OnDestroy {

  readonly ZERO_ADDRESS = zeroAddress;
  readonly placeholders = Array.from({ length: 12 }, (_, i) => i);

  /** Empty is the collection's own activity (slug) */
  readonly address = input<string>('');
  /** A collection or collection group; empty is every collection (the wallet page only) */
  readonly slug = input<string>('');
  /** Name each item's collection: pages that mix them */
  readonly showCollections = input(false);

  readonly pageAddress = computed(() => this.address().toLowerCase());
  /** The kinds picked in the Filter menu: empty is every kind, null is none (a collection's, all unticked) */
  readonly kinds = computed<WalletEventKind[] | null>(() => {
    const picked = this.marketView.activityFilters();
    if (this.address()) return (picked ?? []).flatMap((filter) => filter.kinds);
    const filters = picked ?? COLLECTION_ACTIVITY_DEFAULT;
    if (!filters.length) return null;
    return filters.length === COLLECTION_ACTIVITY_FILTERS.length ? [] : filters.flatMap((filter) => filter.kinds);
  });

  /** Null until the first ones are in */
  private readonly events = signal<WalletEvent[] | null>(null);
  private readonly hasMore = signal(false);
  readonly failed = signal(false);

  readonly rows = computed<ActivityRow[] | null>(() => {
    const events = this.events();
    if (!events) return null;
    const shown = this.hasMore() ? events.length - HELD_BACK : events.length;
    return visibleActivity(events.slice(0, shown), events.slice(shown)) as ActivityRow[];
  });

  private readonly loadMore$ = new Subject<void>();

  private readonly usd = toSignal(this.store.select(dataStateSelectors.selectUsd), { initialValue: 0 });
  private readonly isMobile = toSignal(this.store.select(selectIsMobile), { initialValue: false });
  private readonly collectionsBySlug = toSignal(this.store.select(dataStateSelectors.selectCollections).pipe(
    map((collections) => new Map(collections.map((collection) => [collection.slug, collection]))),
  ), { initialValue: new Map<string, Collection>() });

  private readonly typeLabels: Partial<Record<EventType, string>> = {
    AuctionCreated: 'Auction Created',
    AuctionBid: 'Auction Bid',
    AuctionExtended: 'Auction Extended',
    AuctionSettled: 'Auction Settled',
    bridgeOut: 'Lock',
    bridgeIn: 'Unlock',
  };

  private readonly kindLabels: Record<WalletEventKind, string> = {
    bought: 'Bought',
    sold: 'Sold',
    sent: 'Sent',
    received: 'Received',
    transfer: 'Transfer',
    offered: 'Offered',
    'offer-withdrawn': 'Offer Withdrawn',
    escrow: 'Escrow',
    withdrawn: 'Withdrawn',
    created: 'Created',
    auction: 'Auction',
    wrapped: 'Wrapped',
    unwrapped: 'Unwrapped',
  };

  constructor(
    private store: Store<GlobalState>,
    public dataSvc: DataService,
    private marketView: MarketViewService,
    public gridDisplay: GridDisplayService,
    private el: ElementRef<HTMLElement>,
    private zone: NgZone,
  ) {
    const request = computed(() => ({ address: this.pageAddress(), slug: this.slug(), kinds: this.kinds() }));
    let shown = '';
    toObservable(request).pipe(
      switchMap(({ address, slug, kinds }) => {
        // Another wallet or collection: nothing of the last one's stays. A filter's pick keeps the
        // rows until the new ones are in.
        if (shown !== address + slug) this.events.set(null);
        shown = address + slug;
        return this.load(address, slug, kinds);
      }),
      takeUntilDestroyed(),
    ).subscribe();
  }

  /** The newest events, then more as the end comes near, and new ones as they happen */
  private load(address: string, slug: string, kinds: WalletEventKind[] | null): Observable<unknown> {
    if (!kinds || (!address && !slug)) {
      this.failed.set(false);
      this.hasMore.set(false);
      this.events.set([]);
      return EMPTY;
    }

    const fetch = (offset: number) => this.dataSvc.fetchMarketActivity(address, slug, kinds, offset, PAGE_SIZE);
    const without = (events: WalletEvent[], known: WalletEvent[]) => {
      const txIds = new Set(known.map((event) => event.txId));
      return events.filter((event) => !txIds.has(event.txId));
    };

    const first$ = defer(() => fetch(0)).pipe(
      tap((events) => {
        this.failed.set(false);
        this.hasMore.set(events.length === PAGE_SIZE);
        this.events.set(events);
      }),
      catchError((err) => {
        console.warn('Failed to fetch activity', err);
        this.failed.set(true);
        this.hasMore.set(false);
        this.events.set([]);
        return EMPTY;
      }),
    );

    const more$ = this.loadMore$.pipe(
      exhaustMap(() => !this.hasMore() ? EMPTY : fetch(this.events()?.length ?? 0).pipe(
        tap((events) => {
          const loaded = this.events() ?? [];
          this.hasMore.set(events.length === PAGE_SIZE);
          this.events.set([...loaded, ...without(events, loaded)]);
        }),
        // Tried again at the next row that comes into view
        catchError(() => EMPTY),
      )),
    );

    const new$ = this.dataSvc.watchMarketActivity(address, slug).pipe(
      switchMap(() => fetch(0).pipe(
        tap((events) => {
          const loaded = this.events() ?? [];
          const older = without(loaded, events);
          if (!loaded.length) this.hasMore.set(events.length === PAGE_SIZE);
          this.failed.set(false);
          this.events.set([...events, ...older]);
        }),
        catchError(() => EMPTY),
      )),
    );

    return concat(first$, merge(more$, new$));
  }

  /** One of the last rows came into view (called outside Angular: see appInView) */
  nearEnd = (): void => {
    if (this.hasMore()) this.zone.run(() => this.loadMore$.next());
  };

  label({ event, items }: ActivityRow): string {
    const label = (event.type && this.typeLabels[event.type]) ?? this.kindLabels[event.kind];
    return items.length > 1 ? `${label} Bundle` : label;
  }

  /** A bundle's items, "#12, #34, #56" */
  numbers({ items }: ActivityRow): string {
    return items.map((item) => `#${item.groupNumber ?? item.tokenId}`).join(', ');
  }

  collectionName(slug: string): string {
    return this.collectionsBySlug().get(slug)?.name ?? '';
  }

  /** Another wallet: its own Owned page, in this collection if the page is one's (as on item pages) */
  walletLink(address: string): { path: string[]; queryParams?: { address: string } } {
    return this.slug()
      ? { path: ['/', 'curated', this.slug(), 'market', 'owned'], queryParams: { address } }
      : { path: ['/', address] };
  }

  /** Its transaction. An OpenSea listing is an off-chain order, so it has none. */
  txUrl(event: Event): string | null {
    if (event.blockNumber == null && event.venue === 'opensea') return null;
    return `${environment.explorerUrl}/tx/${event.txHash}`;
  }

  /** "2m ago", or on phones the date, "12/24/26" (as in the item tables) */
  when(date: string | null): string {
    if (!date) return '—';
    return this.isMobile() ? formatShortDate(date) : formatShortAgo(date);
  }

  eth(wei: string | null | undefined): string | null {
    return formatWei(wei);
  }

  usdOf(wei: string | null | undefined): string {
    return formatWeiUsd(wei, this.usd());
  }

  hasTransparentBackground(slug?: string): boolean {
    return this.imageBackgroundColor(slug) === 'transparent';
  }

  imageBackgroundColor(slug?: string): string | null {
    return normalizeDefaultBackground(slug ? this.collectionsBySlug().get(slug)?.defaultBackground : null);
  }

  /**
   * Phones: the pinned headings move sideways with the rows, in browsers without scroll-driven
   * animations (the stylesheet does it elsewhere; see the item tables' onScroll)
   */
  private onScroll = (event: globalThis.Event) => {
    const rows = event.target as HTMLElement;
    const head = this.el.nativeElement.querySelector<HTMLElement>('.table-head');
    if (head && rows.classList?.contains('items')) head.style.transform = `translateX(${-rows.scrollLeft}px)`;
  };

  ngAfterViewInit(): void {
    if (CSS.supports('animation-timeline: --rows')) return;
    this.zone.runOutsideAngular(() => this.el.nativeElement.addEventListener('scroll', this.onScroll, { capture: true, passive: true }));
  }

  ngOnDestroy(): void {
    this.el.nativeElement.removeEventListener('scroll', this.onScroll, { capture: true });
  }
}
