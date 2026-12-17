import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, computed, effect, input, model, signal } from '@angular/core';
import { RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';

import { map, timer } from 'rxjs';

import { Collection } from '@/models/data.state';
import { HomeInscription, HomeSale, OutsideInscription } from '@/models/home';
import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { formatEth, shortWallet } from '@/utils/format-numbers';
import { PopupAnchor } from '@/utils/popup-position';
import { squarify } from '@/utils/treemap';

import { CollectionPopupDirective } from '../collection-popup/collection-popup.directive';
import { FloatingComponent } from '../floating/floating.component';
import { SalePopupComponent } from '../sale-popup/sale-popup.component';

export type ActivityTab = 'live' | 'top' | 'inscriptions';

/** An Inscriptions tile: an item in the collections, or something inscribed outside them */
export type InscriptionTile =
  | { item: HomeInscription; outside: false }
  | { item: OutsideInscription; outside: true };


/**
 * The panel beside the collections table, styled like the auction card: the latest sales across
 * every collection (Live), the biggest sales in the table's range as a mosaic sized by price
 * (Top Sales), and the newest inscriptions, by when they were inscribed: the collections' items
 * and pictures and texts from outside them (Inscriptions).
 */
@Component({
  selector: 'app-activity-panel',
  standalone: true,
  imports: [RouterModule, FloatingComponent, SalePopupComponent, CollectionPopupDirective],
  templateUrl: './activity-panel.component.html',
  styleUrls: ['./activity-panel.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { '(window:scroll)': 'closePopup()' },
})
export class ActivityPanelComponent implements AfterViewInit, OnDestroy {

  recentSales = input<HomeSale[]>([]);
  topSales = input<HomeSale[]>([]);
  inscriptions = input<HomeInscription[]>([]);
  outsideInscriptions = input<OutsideInscription[]>([]);
  collections = input<Map<string, Collection>>(new Map());
  rangeLabel = input('');

  /** The open tab (the page shows the Live filter beside its range buttons) */
  tab = model<ActivityTab>('live');

  /** The open sale pop-up, above the pointer: on a Live row's picture or name, or a Top Sales tile */
  popup = signal<{ sale: HomeSale; anchor: PopupAnchor } | null>(null);

  /** For "4m", "2h": updated every 30 seconds */
  private now = toSignal(timer(0, 30_000).pipe(map(() => Date.now())), { initialValue: Date.now() });

  /** The mosaic's size, for its tiles' shapes */
  private size = signal({ width: 0, height: 0 });
  private resizeObserver?: ResizeObserver;

  /** The newest inscriptions, the collections' and outside them: three across, seven down, filling the panel */
  inscriptionTiles = computed<InscriptionTile[]>(() => {
    const ours = this.inscriptions();
    // The relay's list can be a few minutes old, so a new item can be in both
    const ourIds = new Set(ours.map((item) => item.hashId.toLowerCase()));
    return [
      ...ours.map((item) => ({ item, outside: false as const })),
      ...this.outsideInscriptions()
        .filter((item) => !ourIds.has(item.hashId.toLowerCase()))
        .map((item) => ({ item, outside: true as const })),
    ]
      .sort((a, b) => new Date(b.item.blockTimestamp).getTime() - new Date(a.item.blockTimestamp).getTime())
      .slice(0, 21);
  });

  /** The range's biggest sales, as tiles sized by price */
  tiles = computed(() => {
    const { width, height } = this.size();
    if (!width || !height) return [];
    return squarify(this.topSales(), (sale) => sale.value, width / height);
  });

  eth = formatEth;
  wallet = shortWallet;

  constructor(
    public dataSvc: DataService,
    private el: ElementRef<HTMLElement>,
  ) {
    effect(() => {
      if (this.tab() === 'top') setTimeout(() => this.measure());
    });
  }

  ngAfterViewInit(): void {
    if (typeof ResizeObserver === 'undefined') return;
    this.resizeObserver = new ResizeObserver(() => this.measure());
    this.resizeObserver.observe(this.el.nativeElement);
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
  }

  /** The sale pop-up follows the pointer */
  followPointer(sale: HomeSale, event: MouseEvent): void {
    this.popup.set({ sale, anchor: { x: event.clientX, top: event.clientY, bottom: event.clientY } });
  }

  closePopup(): void {
    this.popup.set(null);
  }

  selectTab(tab: ActivityTab): void {
    this.closePopup();
    this.tab.set(tab);
  }

  private measure(): void {
    const box = this.el.nativeElement.querySelector<HTMLElement>('.mosaic');
    const width = box?.clientWidth ?? 0;
    const height = box?.clientHeight ?? 0;
    const current = this.size();
    if (current.width !== width || current.height !== height) this.size.set({ width, height });
  }

  /**
   * A Live row's word before its wallet, for activity that isn't a sale or transfer (those show
   * "from » to", auction wins too: auctioneer » winner): "Listed", "Auction", "Bid", "Ended"
   */
  activityWord(sale: HomeSale): string | null {
    switch (sale.type) {
      case 'HashOffered': return 'Listed';
      case 'AuctionCreated': return 'Auction';
      case 'AuctionBid': return 'Bid';
      case 'AuctionSettled': return 'Ended';
      default: return null;
    }
  }

  /** The wallet after that word: who did it */
  activityWallet(sale: HomeSale): string | undefined {
    return sale.from;
  }

  /** "now", "4m", "2h", "3d", "5w" */
  ago(timestamp: string): string {
    const seconds = Math.max(0, (this.now() - new Date(timestamp).getTime()) / 1000);
    if (seconds < 60) return 'now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h`;
    if (seconds < 86400 * 7) return `${Math.floor(seconds / 86400)}d`;
    if (seconds < 86400 * 365) return `${Math.floor(seconds / (86400 * 7))}w`;
    return `${Math.floor(seconds / (86400 * 365))}y`;
  }

  itemName(item: HomeSale | HomeInscription): string {
    const collection = this.collections().get(item.slug);
    return `${collection?.singleName ?? ''} #${item.tokenId}`.trim();
  }

  collectionName(item: HomeSale | HomeInscription): string {
    return this.collections().get(item.slug)?.name ?? '';
  }

  imageBackgroundColor(item: HomeSale | HomeInscription): string | null {
    return normalizeDefaultBackground(this.collections().get(item.slug)?.defaultBackground);
  }

  imageUrl(sha: string): string {
    return this.dataSvc.imageUrl(sha);
  }

  /** A picture inscribed outside the collections, as ethscriptions.com serves it */
  outsideImageUrl(hashId: string): string {
    return `https://api.ethscriptions.com/v2/ethscriptions/${hashId}/data`;
  }
}
