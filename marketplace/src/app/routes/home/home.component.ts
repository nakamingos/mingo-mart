import { ChangeDetectionStrategy, Component, computed, isDevMode, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
// import { FormsModule } from '@angular/forms';

// import { NgSelectModule } from '@ng-select/ng-select';

import { Store } from '@ngrx/store';
import { distinctUntilChanged, filter, map, merge, of, shareReplay, switchMap, throttleTime, timer } from 'rxjs';

import { GlobalState } from '@/models/global-state';
import { Collection } from '@/models/data.state';
import { HOME_RANGES, HomeAuction, HomeCollection, HomeRange } from '@/models/home';
// import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { DataService } from '@/services/data.service';

import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as dataStateSelectors from '@/state/data/data-state.selectors';

import { BannerStripComponent } from './components/banner-strip/banner-strip.component';
import { CollectionsBoardComponent } from './components/collections-board/collections-board.component';
import { ActivityPanelComponent, ActivityTab } from './components/activity-panel/activity-panel.component';
import { EarlyInscriptionsComponent } from './components/early-inscriptions/early-inscriptions.component';
import { PointsBannerComponent } from './components/points-banner/points-banner.component';
import { CardRowComponent } from './components/card-row/card-row.component';
import { CollectorCardsComponent } from './components/collector-cards/collector-cards.component';
import { AuctionCardsComponent } from './components/auction-cards/auction-cards.component';
import { VerifiedCardsComponent } from './components/verified-cards/verified-cards.component';
import { SaleCardsComponent } from './components/sale-cards/sale-cards.component';
import { CollectionPopupService } from './components/collection-popup/collection-popup.service';
import { CollectionPopupComponent } from './components/collection-popup/collection-popup.component';
import { FloatingComponent } from './components/floating/floating.component';
import { TooltipDirective } from '@/directives/tooltip.directive';

/** A collection with its home page numbers */
export interface HomeRow {
  collection: Collection;
  stats: HomeCollection;
}

/** How often the page refetches at most, as new blocks are indexed */
const REFRESH_MS = 60_000;

/**
 * Mingo Mart's home page (/): every collection, what's selling and what's up for auction.
 * Sections marked as drafts are placeholders for features Mingo Mart doesn't have yet; they show
 * only in development builds.
 */
@Component({
  selector: 'app-home',
  standalone: true,
  imports: [TooltipDirective, 
    // For Live's filter, hidden for now (see the template)
    // FormsModule,
    // NgSelectModule,
    // FitDropdownDirective,
    BannerStripComponent,
    CollectionsBoardComponent,
    ActivityPanelComponent,
    EarlyInscriptionsComponent,
    PointsBannerComponent,
    CardRowComponent,
    CollectorCardsComponent,
    AuctionCardsComponent,
    VerifiedCardsComponent,
    SaleCardsComponent,
    FloatingComponent,
    CollectionPopupComponent,
  ],
  providers: [CollectionPopupService],
  host: { '(window:scroll)': 'popupSvc.hide()' },
  templateUrl: './home.component.html',
  styleUrls: ['./home.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HomeComponent {

  /** Drafts (features Mingo Mart doesn't have yet) show only in development builds */
  readonly showDrafts = isDevMode();

  readonly ranges = HOME_RANGES;
  // 30 days unless another range is picked
  range = signal<HomeRange>('30d');
  view = signal<'list' | 'heatmap'>('list');

  private collections = toSignal(this.store.select(dataStateSelectors.selectCollections), { initialValue: [] as Collection[] });
  usd = toSignal(this.store.select(dataStateSelectors.selectUsd), { initialValue: 0 });

  /** On arrival, then again as blocks are indexed, at most once a minute */
  private refresh$ = merge(
    of(0),
    this.store.select(appStateSelectors.selectIndexerBlock).pipe(
      filter((block) => !!block),
      distinctUntilChanged(),
      throttleTime(REFRESH_MS, undefined, { leading: false, trailing: true }),
    ),
  ).pipe(shareReplay({ bufferSize: 1, refCount: true }));

  private data = toSignal(this.refresh$.pipe(
    switchMap(() => this.dataSvc.fetchHome()),
    filter((data) => !!data),
  ), { initialValue: null });

  /** Collections by slug */
  collectionsBySlug = computed(() => new Map(this.collections().map((collection) => [collection.slug, collection])));

  /** Each collection's numbers by slug (for the collection pop-up) */
  statsBySlug = computed(() => new Map((this.data()?.collections ?? []).map((stats) => [stats.slug, stats])));

  /** Every collection with its numbers, in the collection dropdown's order, for the banner strip */
  stripRows = computed<HomeRow[]>(() => {
    const data = this.data();
    if (!data) return [];
    const statsBySlug = new Map(data.collections.map((stats) => [stats.slug, stats]));
    return this.collections()
      .filter((collection) => statsBySlug.has(collection.slug))
      .map((collection) => ({ collection, stats: statsBySlug.get(collection.slug)! }));
  });

  /** Every collection with its numbers, biggest volume in the range first (then all-time volume) */
  rows = computed<HomeRow[]>(() => {
    const data = this.data();
    const bySlug = this.collectionsBySlug();
    const range = this.range();
    if (!data) return [];
    return data.collections
      .map((stats) => ({ collection: bySlug.get(stats.slug)!, stats }))
      .filter((row) => !!row.collection)
      .sort((a, b) =>
        (b.stats.ranges[range]?.volume ?? 0) - (a.stats.ranges[range]?.volume ?? 0)
        || (b.stats.ranges.all?.volume ?? 0) - (a.stats.ranges.all?.volume ?? 0)
        || a.collection.id - b.collection.id
      );
  });

  /** The latest 50 sales, for the Live tab and the Recent Sales row */
  recentSales = computed(() => this.data()?.recentSales ?? []);

  /** The activity panel's open tab: the Live filter shows only on Live */
  panelTab = signal<ActivityTab>('live');

  // Live's filter, hidden for now (see the template). With it back, Live shows liveActivity()
  // (fetch_home_activity, migration 20261216020000_home_activity.sql) in place of recentSales().
  //
  // /** What Live shows (none picked: everything). Not kept: every visit starts on Sold. */
  // readonly activityKinds = HOME_ACTIVITY_KINDS;
  // liveKinds = signal<HomeActivityKind[]>(['sold']);
  //
  // /** The latest 50 of those; null until it's loaded */
  // liveActivity = toSignal(combineLatest([toObservable(this.liveKinds), this.refresh$]).pipe(
  //   switchMap(([kinds]) => this.dataSvc.fetchHomeActivity(kinds)),
  // ), { initialValue: null });
  /** The 21 newest items in the collections, for the Inscriptions tab */
  inscriptions = computed(() => this.data()?.inscriptions ?? []);
  /** With the newest inscribed outside them (the relay keeps those a few minutes) */
  outsideInscriptions = toSignal(this.refresh$.pipe(
    switchMap(() => this.dataSvc.fetchOutsideInscriptions()),
  ), { initialValue: [] });
  topSales = computed(() => this.data()?.topSales?.[this.range()] ?? []);
  /** Items numbered under 100, 1,000, 10,000 and 100,000, for Early Inscriptions (mainnet only) */
  early = computed(() => this.data()?.early ?? []);

  /** Checked every 10 seconds, so ended auctions drop off */
  private now = toSignal(timer(0, 10_000).pipe(map(() => Date.now())), { initialValue: Date.now() });

  /** Live auctions: not settled, and not past their end (none yet: waiting for a first bid) */
  liveAuctions = computed<HomeAuction[]>(() => {
    const now = this.now();
    return (this.data()?.auctions ?? []).filter((auction) =>
      !auction.settled && (!auction.endTime || new Date(auction.endTime).getTime() > now)
    );
  });

  rangeLabel = computed(() => this.ranges.find((range) => range.key === this.range())?.label ?? '');

  constructor(
    private store: Store<GlobalState>,
    private dataSvc: DataService,
    public popupSvc: CollectionPopupService,
  ) {}
}
