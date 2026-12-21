import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, input, signal } from '@angular/core';
import { Router, RouterModule } from '@angular/router';

import { HomeCollection, HomeCollectionRange, HomeRange } from '@/models/home';
import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { formatCount, formatEth, formatUsd } from '@/utils/format-numbers';
import { PopupAnchor } from '@/utils/popup-position';
import { squarify } from '@/utils/treemap';

import { FloatingComponent } from '../floating/floating.component';
import { SalePopupComponent } from '../sale-popup/sale-popup.component';

import type { HomeRow } from '../../home.component';
import { canHover } from '@/utils/can-hover';

type HomeTopSale = NonNullable<HomeCollectionRange['topSale']>;

/**
 * The home page's collections, as a table (rank, the collection with its latest sales faded behind
 * it, floor, volume and top sale in the range) or as a heatmap (a tile per collection, sized by its
 * volume in the range, with its numbers on hover). Floor change isn't tracked yet, so it shows "—".
 */
@Component({
  selector: 'app-collections-board',
  standalone: true,
  imports: [RouterModule, FloatingComponent, SalePopupComponent],
  templateUrl: './collections-board.component.html',
  styleUrls: ['./collections-board.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:scroll)': 'leave()' },
})
export class CollectionsBoardComponent implements AfterViewInit, OnDestroy {

  rows = input<HomeRow[]>([]);
  range = input<HomeRange>('24h');
  rangeLabel = input('');
  view = input<'list' | 'heatmap'>('list');
  /** USD per ETH */
  usd = input(0);

  /** The heatmap's size, for its tiles' shapes */
  private size = signal({ width: 0, height: 0 });
  private resizeObserver?: ResizeObserver;

  /** The heatmap tile under the pointer, and the pointer (its numbers show above it) */
  hovered = signal<{ row: HomeRow; anchor: PopupAnchor } | null>(null);

  /** The table's top sale under the pointer: its sale pop-up follows the pointer */
  topSalePopup = signal<{ row: HomeRow; sale: HomeTopSale; anchor: PopupAnchor } | null>(null);

  /** Collections that sold something in the range, as tiles sized by their volume */
  tiles = computed(() => {
    const { width, height } = this.size();
    const range = this.range();
    if (!width || !height) return [];
    return squarify(this.rows(), (row) => row.stats.ranges[range]?.volume ?? 0, width / height);
  });

  eth = formatEth;
  count = formatCount;

  /**
   * How the floor changed over the range: "+12.5%", "−8%", "0%"; "—" for All, or when there's no
   * floor now or then
   */
  floorChange(stats: HomeCollection, range: HomeRange): string {
    if (range === 'all') return '—';
    const then = stats.floorThen?.[range];
    const now = stats.floor;
    if (!then || now === null) return '—';
    const change = (now - then) / then * 100;
    const rounded = Math.round(Math.abs(change) * 10) / 10;
    if (!rounded) return '0%';
    return `${change > 0 ? '+' : '−'}${rounded.toLocaleString('en-US')}%`;
  }

  constructor(
    public dataSvc: DataService,
    private el: ElementRef<HTMLElement>,
    private router: Router,
  ) {
    // The heatmap is measured once it's on the page
    effect(() => {
      if (this.view() === 'heatmap') setTimeout(() => this.measure());
    });
  }

  ngAfterViewInit(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(this.el.nativeElement);
    this.measure();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  /** The heatmap's box (the same size as the table's) */
  private measure(): void {
    const box = this.el.nativeElement.querySelector<HTMLElement>('.heatmap');
    const width = box?.clientWidth ?? this.el.nativeElement.clientWidth;
    const height = box?.clientHeight ?? 0;
    const current = this.size();
    if (current.width !== width || current.height !== height) this.size.set({ width, height });
  }

  usdOf(eth: number): string {
    const usd = this.usd();
    return usd ? formatUsd(eth * usd) : '';
  }

  salesLabel(sales: number): string {
    return sales === 1 ? '1 sale' : `${formatCount(sales)} sales`;
  }

  imageBackgroundColor(defaultBackground?: string | null): string | null {
    return normalizeDefaultBackground(defaultBackground);
  }

  imageUrl(sha: string): string {
    return this.dataSvc.imageUrl(sha);
  }

  /** Shows a tile's numbers centered above the pointer (below it if there isn't room) */
  hover(row: HomeRow, event: MouseEvent): void {
    if (!canHover()) return;
    this.hovered.set({ row, anchor: { x: event.clientX, top: event.clientY, bottom: event.clientY } });
  }

  /** Shows a row's top sale above the pointer */
  showTopSale(row: HomeRow, event: MouseEvent): void {
    const sale = row.stats.ranges[this.range()]?.topSale;
    if (!sale || !canHover()) return;
    this.topSalePopup.set({ row, sale, anchor: { x: event.clientX, top: event.clientY, bottom: event.clientY } });
  }

  /** A row's top sale picture: the item's page, not the row's collection (a new tab with Ctrl / Cmd) */
  openItem(hashId: string, event: Event): void {
    event.preventDefault();
    event.stopPropagation();
    const mouse = event as MouseEvent;
    if (mouse.ctrlKey || mouse.metaKey || mouse.button === 1) {
      window.open(this.router.serializeUrl(this.router.createUrlTree(['/', 'details', hashId])), '_blank');
      return;
    }
    this.leave();
    this.router.navigate(['/', 'details', hashId]);
  }

  leave(): void {
    this.hovered.set(null);
    this.topSalePopup.set(null);
  }
}
