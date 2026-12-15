import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterModule } from '@angular/router';
import { toSignal } from '@angular/core/rxjs-interop';

import { map, timer } from 'rxjs';
import { formatEther } from 'viem';

import { Collection } from '@/models/data.state';
import { HomeAuction } from '@/models/home';
import { getMinimumBid } from '@/models/auctions';
import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { formatEth } from '@/utils/format-numbers';

import { CollectionPopupDirective } from '../collection-popup/collection-popup.directive';

/**
 * The home page's live auctions, one card each (as wide as a Recent Sales card): the item, its
 * current bid (or reserve), time left, how many bids and the smallest next bid. Resting the
 * pointer on a card's collection opens the collection's pop-up.
 */
@Component({
  selector: 'app-auction-cards',
  standalone: true,
  imports: [RouterModule, CollectionPopupDirective],
  templateUrl: './auction-cards.component.html',
  styleUrls: ['../cards.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AuctionCardsComponent {

  auctions = input<HomeAuction[]>([]);
  collections = input<Map<string, Collection>>(new Map());

  private now = toSignal(timer(0, 1000).pipe(map(() => Date.now())), { initialValue: Date.now() });

  constructor(public dataSvc: DataService) {}

  collection(auction: HomeAuction): Collection | undefined {
    return this.collections().get(auction.slug);
  }

  imageBackgroundColor(auction: HomeAuction): string | null {
    return normalizeDefaultBackground(this.collection(auction)?.defaultBackground);
  }

  imageUrl(sha: string): string {
    return `${this.dataSvc.staticUrl}/static/images/${sha}`;
  }

  /** "Current bid", or "Reserve" before the first bid */
  bidLabel(auction: HomeAuction): string {
    if (BigInt(auction.amount || 0) > BigInt(0)) return 'Current bid';
    return BigInt(auction.reservePrice || 0) > BigInt(0) ? 'Reserve' : 'No reserve';
  }

  bidValue(auction: HomeAuction): string {
    const amount = BigInt(auction.amount || 0);
    const value = amount > BigInt(0) ? amount : BigInt(auction.reservePrice || 0);
    return value > BigInt(0) ? formatEth(Number(formatEther(value))) : '—';
  }

  /** The smallest bid the auction house takes next */
  minimumBid(auction: HomeAuction): string {
    const minimum = getMinimumBid({
      amount: auction.amount,
      minBidIncrementPercentage: auction.minBidIncrementPercentage,
      reservePrice: auction.reservePrice ?? '0',
    } as any);
    return formatEth(Number(formatEther(minimum)));
  }

  /** "2d 4h", "45m 10s"; an auction without an end yet starts its clock on the first bid */
  timeLeft(auction: HomeAuction): string {
    if (!auction.endTime) return 'On first bid';
    const seconds = Math.max(0, Math.floor((new Date(auction.endTime).getTime() - this.now()) / 1000));
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${minutes}m`;
    return `${minutes}m ${seconds % 60}s`;
  }

  bidsLabel(bids: number): string {
    return bids === 0 ? 'No bids' : bids === 1 ? '1 bid' : `${bids} bids`;
  }
}
