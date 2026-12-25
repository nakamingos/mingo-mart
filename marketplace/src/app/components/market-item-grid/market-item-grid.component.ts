import { AfterViewInit, Component, computed, ElementRef, EventEmitter, Input, NgZone, OnChanges, OnDestroy, Output, QueryList, signal, SimpleChanges, ViewChildren, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { NgxPaginationModule } from 'ngx-pagination';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { WaIntersectionObserver } from '@ng-web-apis/intersection-observer';
import { formatEther } from 'viem';

import { GlobalState, TraitFilter } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { GridDisplay, ViewType } from '@/models/view-types';
import { MarketItem } from '@/models/db';

import { DataService } from '@/services/data.service';
import { MarketSortService } from '@/services/market-sort.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { ArtworkContrastDirective } from '@/directives/artwork-contrast.directive';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';
import { FormatCashPipe } from '@/pipes/format-cash.pipe';
import { SortPipe } from '@/pipes/sort.pipe';
import { AttributeFilterPipe } from '@/pipes/attribute-filter';
import { ImageUrlPipe } from '@/pipes/image-url.pipe';
import { RankPipe } from '@/pipes/rank.pipe';
import { SortOption } from '@/models/sorts.model';
import { formatEth, formatUsd } from '@/utils/format-numbers';
import { formatShortAgo, formatShortDate } from '@/utils/format-time';

import { environment } from '@environments/environment';

import * as dataStateSelectors from '@/state/data/data-state.selectors';
import { selectIsMobile } from '@/state/app/app-state.selectors';
import * as marketStateActions from '@/state/market/market-state.actions';
import * as marketStateSelectors from '@/state/market/market-state.selectors';

/** A table column after the item: its heading, and the sorts its heading switches between (the
 * first click picks the first) */
export interface TableColumn {
  key: 'offered' | 'price' | 'rank' | 'floor' | 'cost' | 'received' | 'lastSale' | 'owner' | 'listed';
  label: string;
  /** None: it never sorts */
  sorts: [SortOption, SortOption] | [];
  /** The ascending one of the two, for the heading's arrow */
  ascending?: SortOption;
  width: string;
}

const TABLE_COLUMNS: Record<TableColumn['key'], TableColumn> = {
  offered: { key: 'offered', label: 'Offered Price', sorts: [SortOption.PRICE_LOW, SortOption.PRICE_HIGH], ascending: SortOption.PRICE_LOW, width: '12rem' },
  // The same, on the collection pages
  price: { key: 'price', label: 'Price', sorts: [SortOption.PRICE_LOW, SortOption.PRICE_HIGH], ascending: SortOption.PRICE_LOW, width: '12rem' },
  lastSale: { key: 'lastSale', label: 'Last Sale', sorts: [SortOption.LAST_SALE_HIGH, SortOption.LAST_SALE_LOW], ascending: SortOption.LAST_SALE_LOW, width: '12rem' },
  owner: { key: 'owner', label: 'Owner', sorts: [], width: '16rem' },
  // Newest first
  listed: { key: 'listed', label: 'Listed', sorts: [SortOption.RECENTLY_LISTED, SortOption.OLDEST_LISTED], ascending: SortOption.OLDEST_LISTED, width: '9rem' },
  // Rank 1 first is "Rank High"
  rank: { key: 'rank', label: 'Rank', sorts: [SortOption.RANK_HIGH, SortOption.RANK_LOW], ascending: SortOption.RANK_HIGH, width: '8rem' },
  floor: { key: 'floor', label: 'Floor Price', sorts: [SortOption.FLOOR_LOW, SortOption.FLOOR_HIGH], ascending: SortOption.FLOOR_LOW, width: '11rem' },
  cost: { key: 'cost', label: 'Cost', sorts: [SortOption.COST_LOW, SortOption.COST_HIGH], ascending: SortOption.COST_LOW, width: '12rem' },
  // Newest first
  received: { key: 'received', label: 'Received', sorts: [SortOption.RECENTLY_RECEIVED, SortOption.OLDEST_RECEIVED], ascending: SortOption.OLDEST_RECEIVED, width: '9rem' },
};

/** A collection's table on phones, sorted by rank */
const PHONE_RANK_COLUMNS: TableColumn[] = [
  { ...TABLE_COLUMNS.rank, width: '5.5rem' },
  { ...TABLE_COLUMNS.price, width: '9.5rem' },
];

@Component({
  selector: 'app-market-item-grid',
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    ArtworkContrastDirective,
    NgxPaginationModule,
    WaIntersectionObserver,

    VenueLogoComponent,
    WalletAddressDirective,

    WeiToEthPipe,
    FormatCashPipe,
    SortPipe,
    AttributeFilterPipe,
    ImageUrlPipe,
    RankPipe,
  ],
  host:  {
    '[class.selectable]': 'selectable',
    '[class.hover-select]': 'selectable && hoverSelect && !isTable',
    '[class]': 'viewType',
    '[class.narrow]': 'narrow',
    '[class.hide-prices]': '!showPrices',
    '[class.hide-details]': '!showDetails',
    '[attr.data-display]': 'display',
    '[style.--fit-columns]': 'fitColumns',
    '[style.--fit-columns-mobile]': 'fitColumnsMobile',
    '[style.grid-template-columns]': 'screenColumnsTemplate()',
    '[style.--mosaic-columns]': 'mosaicColumns()',
    '[class.gallery]': 'isGallery',
    '[style.--table-columns]': 'isTable ? tableTemplate() : null',
    '[style.--table-min-width]': 'isTable ? tableMinWidth() : null',
  },
  templateUrl: './market-item-grid.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-item-grid.component.scss']
})

export class MarketItemGridComponent implements OnChanges, AfterViewInit, OnDestroy {

  @ViewChildren('marketItemCheck') marketItemCheck!: QueryList<ElementRef<HTMLInputElement>>;

  escrowAddress = environment.marketAddress;

  @Input() marketType!: MarketType;
  @Input() activeSort!: SortOption;
  @Input() narrow: boolean = false;

  @Input() viewType: ViewType = 'market';
  @Input() slug!: string;
  @Input() marketItemData!: MarketItem[] | null;
  @Input() total: number = 0;
  @Input() limit: number = 0;

  /**
   * How many items a compact grid's item size is based on. Set it to match another grid's size.
   * Defaults to this grid's own items.
   */
  @Input() fitCount?: number;

  /**
   * Market grids: how many items the item size is based on (the collection's size, so every grid
   * page of a collection matches). A collection that fits on the screen gets fewer, larger columns,
   * as large as fit without making the page longer. Unset keeps the stylesheet's columns.
   */
  @Input() screenFitCount?: number;

  @Input() defaultBackground?: string | null;

  /**
   * Market page grids: the layout picked in the toolbar. Unset is the stylesheet's grid, the same
   * as 'grid'.
   */
  @Input() display: GridDisplay | null = null;
  /**
   * The collection fits in one row (see ONE_ROW_MAX): the mosaic lays its items out in gallery
   * rows, each image its own shape, every row as wide as the grid
   */
  @Input() gallery: boolean = false;
  /**
   * Market page grids: the toolbar's Full width (the page past its usual maximum width). The grid,
   * large grid and mosaic get more columns, so their items stay their usual size.
   */
  @Input() fullWidth: boolean = false;
  @Input() showPrices: boolean = true;
  /** Everything under each item: number, venue logo, price */
  @Input() showDetails: boolean = true;

  @Input() showLabels: boolean = true;
  @Input() traitFilters!: TraitFilter | null;
  @Input() observe: boolean = false;

  @Input() selectable: boolean = false;
  /**
   * Selectable outside Select mode: the grids show an item's checkbox while it's hovered (or
   * checked), and only the checkbox selects, the rest of the card is still the item's link
   */
  @Input() hoverSelect: boolean = false;
  @Input() selectAll: boolean = false;

  @Input() walletAddress!: string | null | undefined;

  /**
   * The sorts this page offers (its Sort menu's): a table heading whose sorts are among them can be
   * clicked to sort by it. Null: no heading sorts.
   */
  @Input() sortOptions: SortOption[] | null = null;

  @Output() selectedChange = new EventEmitter<{ [string: MarketItem['hashId']]: MarketItem }>();
  @Input() selected: { [string: MarketItem['hashId']]: MarketItem } = {};

  limitArr: number[] = [];

  /**
   * Compact grids are sized for `limit` items (22 columns on desktop, 10 on mobile). If `fitCount`
   * is lower, use fewer, larger columns, so that many items would fill the same area. Null keeps
   * the stylesheet's column count.
   */
  fitColumns: number | null = null;
  fitColumnsMobile: number | null = null;

  usd$ = this.store.select(dataStateSelectors.selectUsd);
  collections$ = this.store.select(dataStateSelectors.selectCollections);

  private usd = toSignal(this.usd$, { initialValue: 0 });
  private isMobile = toSignal(this.store.select(selectIsMobile), { initialValue: false });

  /**
   * Each collection's floor in wei, from the page's listings (as the stats bar works it out:
   * bundles don't count). The wallet page's items bring their own (collectionFloor).
   */
  private listingFloors = toSignal(this.store.select(marketStateSelectors.selectListings), { initialValue: null });
  floorBySlug = computed(() => {
    const floors = new Map<string, bigint>();
    for (const item of this.listingFloors() ?? []) {
      if (!item.listing && (item.externalListing?.bundleSize ?? 1) > 1) continue;
      const value = (item.listing ?? item.externalListing)?.minValue;
      if (!value || value === '0') continue;
      const wei = BigInt(value);
      const floor = floors.get(item.slug);
      if (floor === undefined || wei < floor) floors.set(item.slug, wei);
    }
    return floors;
  });

  get isTable(): boolean {
    return this.display === 'table' || this.display === 'compact-table';
  }

  /** The table's columns after the item, as they apply to this page and its sort */
  get tableColumns(): TableColumn[] {
    const owned = this.marketType === 'owned';
    const rankSorted = this.activeSort === SortOption.RANK_HIGH || this.activeSort === SortOption.RANK_LOW;
    if (!owned) {
      // A collection's (or group's) For Sale, Auctions and All. Phones: only the price
      // (and the rank, sorted by it; both narrower, to fit a 360px screen).
      if (this.isMobile()) return rankSorted ? PHONE_RANK_COLUMNS : [TABLE_COLUMNS.price];
      return [
        ...(rankSorted ? [TABLE_COLUMNS.rank] : []),
        TABLE_COLUMNS.price,
        TABLE_COLUMNS.lastSale,
        TABLE_COLUMNS.owner,
        TABLE_COLUMNS.listed,
      ];
    }
    // Cost only where the owner's purchases are known, and one of these items was bought
    const hasCost = !!this.marketItemData?.some((item) => item.cost && item.cost !== '0');
    return [
      TABLE_COLUMNS.offered,
      ...(rankSorted ? [TABLE_COLUMNS.rank] : []),
      // Only where the page mixes collections (it offers the floor sorts): in one, it's the same for all
      ...(this.canSortBy(TABLE_COLUMNS.floor.sorts) ? [TABLE_COLUMNS.floor] : []),
      ...(hasCost ? [TABLE_COLUMNS.cost] : []),
      TABLE_COLUMNS.received,
    ];
  }

  /** The image, the item's number, then each column */
  tableTemplate(): string {
    return ['var(--row-image)', 'minmax(0, 1fr)', ...this.tableColumns.map((column) => column.width)].join(' ');
  }

  /** Phones: the width every column needs (the table scrolls sideways when the screen is narrower) */
  tableMinWidth(): string {
    const widths = ['var(--select-column, 0rem)', 'var(--row-image)', '8rem', ...this.tableColumns.map((column) => column.width)];
    return `calc(${widths.join(' + ')} + ${this.tableColumns.length + 1} * var(--table-gap))`;
  }

  /** When it was listed, here or on another market, or its auction started; null for neither */
  listedAt(item: MarketItem): string | null {
    return (item.listing ?? item.externalListing)?.createdAt ?? item.auction?.startTime ?? null;
  }

  /** A time column's: "2m ago", or on phones the date, "12/24/26" */
  when(date: Date | string): string {
    return this.isMobile() ? formatShortDate(date) : formatShortAgo(date);
  }

  /** Whether a heading can sort: both its sorts are on this page's Sort menu */
  canSortBy(sorts: SortOption[]): boolean {
    return !!this.sortOptions && !!sorts.length && sorts.every((sort) => this.sortOptions!.includes(sort));
  }

  /** A heading's click: its first sort, or the other one if it's already sorted by the first */
  sortBy(sorts: SortOption[]): void {
    if (!this.canSortBy(sorts)) return;
    const activeSort = sorts[0] === this.activeSort && sorts[1] ? sorts[1] : sorts[0];
    if (activeSort === this.activeSort) return;
    this.marketSortSvc.setSort(activeSort);
  }

  /** Its collection's floor in wei, or null */
  floorOf(item: MarketItem): string | null {
    if (item.collectionFloor) return item.collectionFloor;
    const floor = this.floorBySlug().get(item.slug);
    return floor === undefined ? null : floor.toString();
  }

  /** A wei amount as the home page's table shows it, "Ξ0.0042" ("<Ξ0.0001" if it's less); null for none */
  eth(wei: string | null | undefined): string | null {
    if (!wei || wei === '0') return null;
    const formatted = formatEth(Number(formatEther(BigInt(wei))));
    return formatted === 'Ξ0' ? '<Ξ0.0001' : formatted;
  }

  /** Its worth in USD, "$12.40", once the price is in */
  usdOf(wei: string | null | undefined): string {
    const usd = this.usd();
    return wei && wei !== '0' && usd ? formatUsd(Number(formatEther(BigInt(wei))) * usd) : '';
  }

  showLoadMore: boolean = false;
  ranksActive = signal(false);

  /** Columns set by screenFitCount or Full width, or null for the stylesheet's */
  screenColumns = signal<number | null>(null);
  /** The mosaic's columns with Full width, or null for the stylesheet's */
  mosaicColumns = signal<number | null>(null);
  screenColumnsTemplate = computed(() => {
    const columns = this.screenColumns();
    return columns ? `repeat(${columns}, calc(100% / ${columns}))` : null;
  });
  get isGallery(): boolean {
    return this.gallery && this.display === 'mosaic' && this.viewType === 'market';
  }

  /** Each image's width / height, once it has loaded (gallery rows) */
  private imageRatios = new Map<string, number>();
  /** Gallery rows: each item's width (px) and image shape, by hashId; null until worked out */
  galleryLayout = signal<Record<string, { width: number; ratio: number }> | null>(null);
  private galleryFrame = 0;

  private resizeObserver?: ResizeObserver;
  private lastWidth = 0;
  private onWindowResize = () => {
    this.updateScreenColumns();
    this.updateGallery();
  };

  /**
   * Tables on phones: the pinned headings move sideways with the rows. Only for browsers without
   * scroll-driven animations (iPhones before iOS 26): the stylesheet does it elsewhere, without the
   * lag this has.
   */
  private onScroll = (event: Event) => {
    const rows = event.target as HTMLElement;
    if (!rows.classList?.contains('items')) return;
    const head = (this.el.nativeElement as HTMLElement).querySelector<HTMLElement>(':scope > .table-head-wrapper > .table-head');
    if (head) head.style.transform = `translateX(${-rows.scrollLeft}px)`;
  };

  ngAfterViewInit(): void {
    // Outside Angular: nothing to update on each scroll. (Scroll events don't bubble, so captured.)
    if (!CSS.supports('animation-timeline: --rows')) {
      this.zone.runOutsideAngular(() => this.el.nativeElement.addEventListener('scroll', this.onScroll, { capture: true, passive: true }));
    }

    if (typeof ResizeObserver === 'undefined') return;
    // Only width matters: reacting to the grid's own height change could flip back and forth
    this.resizeObserver = new ResizeObserver(([entry]) => {
      if (Math.abs(entry.contentRect.width - this.lastWidth) < 1) return;
      this.lastWidth = entry.contentRect.width;
      this.updateScreenColumns();
      this.updateGallery();
    });
    this.resizeObserver.observe(this.el.nativeElement);
    window.addEventListener('resize', this.onWindowResize);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    window.removeEventListener('resize', this.onWindowResize);
    this.el.nativeElement.removeEventListener('scroll', this.onScroll, { capture: true });
    cancelAnimationFrame(this.galleryFrame);
  }

  /** Gallery rows: an image loaded, so its shape is known */
  onImageLoad(hashId: string, event: Event): void {
    if (!this.isGallery) return;
    const img = event.target as HTMLImageElement;
    if (!img.naturalWidth || !img.naturalHeight || img.src.includes('loadingmingo')) return;
    const ratio = img.naturalWidth / img.naturalHeight;
    if (this.imageRatios.get(hashId) === ratio) return;
    this.imageRatios.set(hashId, ratio);
    // Once for a batch of images loading together
    cancelAnimationFrame(this.galleryFrame);
    this.galleryFrame = requestAnimationFrame(() => this.updateGallery());
  }

  /**
   * Gallery rows: splits the items (in the order shown) into rows of about 3 (2 on phones), as
   * even in height as their shapes allow. Every image in a row is the same height, and the row
   * fills the grid's width (shorter, centred, if it would be taller than 3/4 of the screen).
   */
  private updateGallery(): void {
    if (!this.isGallery) {
      if (this.galleryLayout()) this.galleryLayout.set(null);
      return;
    }
    const host = this.el.nativeElement as HTMLElement;
    const items = Array.from(host.querySelectorAll<HTMLElement>(':scope > .items > .item[data-gallery-id]'));
    const width = host.clientWidth;
    if (!items.length || width <= 0) return;

    const gap = parseFloat(getComputedStyle(host).columnGap) || 0;
    const ids = items.map((item) => item.dataset['galleryId']!);
    const ratios = ids.map((id) => this.imageRatios.get(id) ?? 1);
    const perRow = window.innerWidth <= 800 ? 2 : 3;
    const maxHeight = window.innerHeight * .75;

    const layout: Record<string, { width: number; ratio: number }> = {};
    let start = 0;
    for (const count of galleryRows(ratios, Math.ceil(ids.length / perRow))) {
      const row = ratios.slice(start, start + count);
      const height = Math.min((width - gap * (count - 1)) / row.reduce((sum, ratio) => sum + ratio, 0), maxHeight);
      // Rounded down, so a row never comes out a fraction too wide and wraps
      row.forEach((ratio, i) => layout[ids[start + i]] = { width: Math.floor(ratio * height * 100) / 100, ratio });
      start += count;
    }
    this.galleryLayout.set(layout);
  }

  /**
   * The stylesheet's column count for market grids at this screen width (keep in step with the
   * .scss): the grid (and grids without a layout), or the large grid
   */
  private normalMarketColumns(): number {
    const base = this.stylesheetColumns();
    return Math.max(base, Math.round(base * this.widthScale()));
  }

  /**
   * Full width: how many times wider the grid is than at the page's usual maximum width (140rem, less
   * its 3rem margins and, beside the comments, their column). 1 otherwise.
   */
  private widthScale(): number {
    if (!this.fullWidth || this.viewType !== 'market') return 1;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const usual = (140 - 6 - (this.narrow ? 34 : 0)) * rem;
    return Math.max(1, (this.el.nativeElement as HTMLElement).clientWidth / usual);
  }

  private stylesheetColumns(): number {
    const width = window.innerWidth;
    if (this.display === 'large-grid') {
      if (width <= 800) return 3;
      if (width <= 1000) return this.narrow ? 4 : 6;
      if (width <= 1200) return this.narrow ? 5 : 7;
      return this.narrow ? 6 : 9;
    }
    if (width <= 800) return 4;
    if (width <= 1000) return this.narrow ? 7 : 10;
    if (width <= 1200) return this.narrow ? 9 : 12;
    return this.narrow ? 11 : 16;
  }

  /** Works out screenColumns from the grid's width and the room left above the footer */
  private updateScreenColumns(): void {
    const count = this.screenFitCount ?? 0;
    const host = this.el.nativeElement as HTMLElement;
    const main = host.closest('main');
    const scale = this.widthScale();

    // Full width: the mosaic's columns grow with the grid (the stylesheet's 9, or 6 beside comments)
    const mosaicBase = this.narrow ? 6 : 9;
    this.mosaicColumns.set(this.display === 'mosaic' && scale > 1 && !this.isGallery ? Math.round(mosaicBase * scale) : null);

    // Only the two gapless grids grow their items to fit the screen; the other layouts are set sizes
    const fits = !this.display || this.display === 'grid' || this.display === 'large-grid';
    const fullWidthColumns = this.viewType === 'market' && fits && scale > 1 ? this.normalMarketColumns() : null;
    if (this.viewType !== 'market' || !fits || count <= 0 || !main) {
      this.screenColumns.set(fullWidthColumns);
      return;
    }

    // Item height beyond its square image (labels), measured from items on the page
    const items = Array.from(host.querySelectorAll<HTMLElement>(':scope > .items > .item:not(.more)')).slice(0, 50);
    if (!items.length) return; // wait for items to measure
    const labelHeight = Math.max(0, ...items.map((item) => item.getBoundingClientRect().height - item.getBoundingClientRect().width));

    // The page's main area is at least a set height (the footer starts below it): the grid can
    // grow down to there, less the padding and wrappers below it, without making the page longer
    const scrollY = window.scrollY;
    const mainStyle = getComputedStyle(main);
    const mainTop = main.getBoundingClientRect().top + scrollY;
    const minHeight = parseFloat(mainStyle.minHeight) || 0;
    const borderBox = mainStyle.boxSizing === 'border-box';
    const contentBottom = borderBox
      ? mainTop + minHeight - parseFloat(mainStyle.paddingBottom) - parseFloat(mainStyle.borderBottomWidth)
      : mainTop + parseFloat(mainStyle.paddingTop) + minHeight;
    let below = parseFloat(getComputedStyle(host).marginBottom) || 0;
    for (let el = host.parentElement; el && el !== main; el = el.parentElement) {
      const style = getComputedStyle(el);
      below += (parseFloat(style.paddingBottom) || 0) + (parseFloat(style.borderBottomWidth) || 0) + (parseFloat(style.marginBottom) || 0);
    }
    const available = contentBottom - below - (host.getBoundingClientRect().top + scrollY);

    this.screenColumns.set(screenFitColumns({
      count,
      normalColumns: this.normalMarketColumns(),
      width: host.clientWidth,
      available,
      labelHeight,
      rowGap: parseFloat(getComputedStyle(host).rowGap) || 0,
    }) ?? fullWidthColumns);
  }

  private updateFitColumns(): void {
    const count = Math.min(this.fitCount ?? this.marketItemData?.length ?? 0, this.limit);
    const fit = this.viewType === 'compact' && count > 0 && this.limit > 0;
    this.fitColumns = fit ? fitColumnCount(count, 22, Math.ceil(this.limit / 22)) : null;
    this.fitColumnsMobile = fit ? fitColumnCount(count, 10, Math.ceil(this.limit / 10)) : null;
  }

  constructor(
    private store: Store<GlobalState>,
    private el: ElementRef,
    private zone: NgZone,
    public dataSvc: DataService,
    private marketSortSvc: MarketSortService,
  ) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.limit) {
      this.limitArr = Array.from({length: this.limit}, (_, i) => i);
    }

    if (changes.limit || changes.marketItemData || changes.viewType || changes.fitCount) {
      this.updateFitColumns();
    }

    if (changes.screenFitCount || changes.narrow || changes.viewType || changes.marketItemData || changes.display || changes.showPrices || changes.showDetails || changes.fullWidth) {
      // After the items render, so they can be measured
      setTimeout(() => this.updateScreenColumns());
    }

    if (changes.gallery || changes.display || changes.viewType || changes.marketItemData || changes.activeSort || changes.traitFilters || changes.narrow) {
      // After the items render, in their new order
      setTimeout(() => this.updateGallery());
    }

    if (changes.selected && !changes.selected.firstChange) {
      this.marketItemCheck?.forEach((checkbox) => {
        const hashId = checkbox.nativeElement.dataset.hashId;
        if (!hashId) return;
        checkbox.nativeElement.checked = !!this.selected[hashId];
      });
    }

    if (changes.selectAll) {
      this.marketItemCheck?.forEach((checkbox) => {
        if (!this.marketItemData) return;
        checkbox.nativeElement.checked = this.selectAll;

        const hashId = checkbox.nativeElement.dataset.hashId;
        if (!hashId) return;

        const marketItem = this.marketItemData.find((marketItem) => marketItem.hashId === hashId);
        if (!marketItem) return;
        this.selectMarketItem(marketItem, true, !this.selectAll);
      });
    }

    if (changes.traitFilters && !changes.traitFilters.firstChange) {
      this.limit = 250;
    }

    if (changes.total || changes.marketItemData) {
      this.showLoadMore = this.hasMoreToLoad();
    }
  }

  selectMarketItem(
    marketItem: MarketItem,
    upsert: boolean = false,
    remove: boolean = false
  ) {
    if (remove) {
      const selected = { ...this.selected };
      delete selected[marketItem.hashId];
      this.selected = selected;
      this.selectedChange.emit(this.selected);
      return;
    }

    if (upsert) {
      if (!this.selected[marketItem.hashId]) this.selected[marketItem.hashId] = marketItem;
    } else {
      if (this.selected[marketItem.hashId]) {
        const selected = { ...this.selected };
        delete selected[marketItem.hashId];
        this.selected = selected;
      } else {
        this.selected[marketItem.hashId] = marketItem;
      }
    }

    this.selectedChange.emit(this.selected);
  }

  onIntersection($event: IntersectionObserverEntry[]): void {
    if (!this.observe || !this.marketItemData) return;

    $event.forEach((entry) => {
      if (entry.isIntersecting) {

        const target = entry.target as HTMLElement;
        const index = Number(target.dataset.index) + 1;
        const limit = this.limit;

        // console.log({
        //   children: this.childrenLength(),
        //   index,
        //   limit,
        //   total: this.total,
        // });

        if (index >= (this.childrenLength() - 50)) {
          this.limit = this.limit >= this.total ? this.total : this.childrenLength() + 250;
        }

        this.showLoadMore = this.hasMoreToLoad();
      }
    });
  }

  loadMore() {
    if (this.marketType === 'all') {
      this.store.dispatch(
        marketStateActions.setPagination({
          pagination: {
            fromIndex: this.childrenLength() || 0,
            toIndex: this.limit >= this.total ? this.total : this.limit,
          }
        })
      );
    }
  }

  /** Whether the database has more matching items than are loaded (Load More) */
  private hasMoreToLoad(): boolean {
    return (this.marketItemData?.length ?? 0) < this.total;
  }

  childrenLength() {
    return (this.el.nativeElement as HTMLElement).querySelectorAll(':scope > .items > .item:not(.more)').length;
  }

  private getDefaultBackground(marketItem?: MarketItem): string | null | undefined {
    return marketItem?.collection && 'defaultBackground' in marketItem.collection
      ? marketItem.collection.defaultBackground
      : this.defaultBackground;
  }

  baseImageBackgroundColor(marketItem?: MarketItem): string | null {
    return normalizeDefaultBackground(this.getDefaultBackground(marketItem));
  }

  hasTransparentBackground(marketItem?: MarketItem): boolean {
    return normalizeDefaultBackground(this.getDefaultBackground(marketItem)) === 'transparent';
  }
}

/**
 * Columns for a market grid of `count` items, as large as fit in `available` height (null: keep
 * the normal columns). Never more columns than normal, so items are never smaller than usual.
 * Fewer items than a row fill one row; more get the fewest columns whose rows all fit.
 */
export function screenFitColumns(args: {
  count: number;
  normalColumns: number;
  width: number;
  available: number;
  /** An item's height beyond its square image */
  labelHeight: number;
  rowGap: number;
}): number | null {
  const { count, normalColumns, width, available, labelHeight, rowGap } = args;
  if (count <= 0 || width <= 0) return null;
  // Fewer items than a row: one row, as wide as fits; if even that's taller than the room left,
  // still one row across the grid (the page gets a little longer)
  const oneRow = count < normalColumns ? count : null;
  if (available <= 0) return oneRow;

  const height = (columns: number) => {
    const rows = Math.ceil(count / columns);
    return rows * (width / columns + labelHeight) + (rows - 1) * rowGap;
  };
  const first = oneRow ?? 1;
  for (let columns = first; columns < normalColumns; columns++) {
    if (height(columns) <= available) return columns;
  }
  return oneRow;
}

/**
 * Gallery rows: how many items go in each row, keeping their order. Splits items with these shapes
 * (width / height) into `rowCount` rows whose shapes add up as evenly as possible, so the rows,
 * each filling the same width, come out about the same height.
 */
export function galleryRows(ratios: number[], rowCount: number): number[] {
  const n = ratios.length;
  const rows = Math.max(1, Math.min(rowCount, n));
  const target = ratios.reduce((sum, ratio) => sum + ratio, 0) / rows;
  const sums = [0];
  ratios.forEach((ratio, i) => sums.push(sums[i] + ratio));

  // cost[r][i]: the best split of the first i items into r rows; from[r][i]: where its last row starts
  const cost = Array.from({ length: rows + 1 }, () => new Array<number>(n + 1).fill(Infinity));
  const from = Array.from({ length: rows + 1 }, () => new Array<number>(n + 1).fill(0));
  cost[0][0] = 0;
  for (let r = 1; r <= rows; r++) {
    for (let i = r; i <= n; i++) {
      for (let j = r - 1; j < i; j++) {
        const c = cost[r - 1][j] + (sums[i] - sums[j] - target) ** 2;
        if (c < cost[r][i]) {
          cost[r][i] = c;
          from[r][i] = j;
        }
      }
    }
  }

  const counts: number[] = [];
  for (let r = rows, i = n; r > 0; r--) {
    counts.unshift(i - from[r][i]);
    i = from[r][i];
  }
  return counts;
}

/**
 * The fewest columns (so the largest square items) that fit `count` items in the area a full grid
 * of `baseColumns` x `baseRows` takes: rows used x item size must not exceed that area's height.
 */
export function fitColumnCount(count: number, baseColumns: number, baseRows: number): number {
  let fit = baseColumns;
  for (let columns = 1; columns < baseColumns; columns++) {
    if (Math.ceil(count / columns) * baseColumns <= baseRows * columns) {
      fit = columns;
      break;
    }
  }
  // Two rows whose second is less than half full (10 items as 9 and 1): with an even count, two
  // even rows instead (5 and 5), larger items taking the extra height
  const spill = count - fit;
  if (spill > 0 && spill < fit / 2 && count % 2 === 0) return count / 2;
  return fit;
}
