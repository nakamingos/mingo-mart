import { Component, input, output, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { toObservable } from '@angular/core/rxjs-interop';
import { combineLatest, distinctUntilChanged, map, of, shareReplay, startWith, switchMap, tap } from 'rxjs';
import { formatEther, zeroAddress } from 'viem';

import { Collection } from '@/models/data.state';
import { Auction, MarketItem } from '@/models/db';
import { bidWei, sameAuction } from '@/utils/transaction-guards';
import { txErrorMessage } from '@/utils/tx-error-message';
import { getMinimumBid } from '@/models/auctions';
import { GlobalState, Notification } from '@/models/global-state';

import { Web3Service, type WalletIntent } from '@/services/web3.service';
import { DataService } from '@/services/data.service';
import { UtilService } from '@/services/util.service';

import { TimerComponent } from './timer/timer.component';
import { BidHistoryComponent } from './bid-history/bid-history.component';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { upsertNotification } from '@/state/notification/notification.actions';
import * as appStateSelectors from '@/state/app/app-state.selectors';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    ReactiveFormsModule,

    TimerComponent,
    BidHistoryComponent,

    WalletAddressDirective,

    WeiToEthPipe
  ],
  selector: 'app-auction',
  templateUrl: './auction.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./auction.component.scss']
})

export class AuctionComponent {

  zeroAddr = zeroAddress;

  item = input.required<MarketItem>();
  item$ = toObservable(this.item);

  collection = input<Collection | undefined>();
  collection$ = toObservable(this.collection);

  navButtons = input<boolean>(false);
  /** How many of the collection's auctions are live, for the header ("2 Live Auctions") */
  liveCount = input<number>(1);
  nextClicked = output<void>();
  prevClicked = output<void>();

  submitting = signal(false);
  private confirmedAuction: Auction | null = null;
  private bidWallet?: WalletIntent;
  private displayedAuction: Auction | null = null;

  itemWithAuction$ = combineLatest([this.item$, this.collection$]).pipe(
    switchMap(([item, collection]) => {
      if (!item || (!item.auction && !item.isAuctioned) || !item.prevOwner) return of(null);
      return this.web3Svc.watchAuctionByPrevOwnerAndHashId({
        prevOwner: item.prevOwner, hashId: item.hashId,
      }).pipe(
        map((auction): MarketItem | null => auction ? { ...item, collection: item.collection ?? collection, auction } : null),
        startWith(null),
      );
    }),
    tap(item => {
      const auction = item?.auction ?? null;
      if (!this.displayedAuction || !sameAuction(this.displayedAuction, auction)) {
        this.resetBid();
        this.auctionComplete.set(!!auction?.endTime && Date.parse(auction.endTime) <= Date.now());
      }
      this.displayedAuction = auction;
      if (auction && this.confirmedAuction && !sameAuction(this.confirmedAuction, auction)) {
        this.confirmedAuction = null;
      }
    }),
    shareReplay({ bufferSize: 1, refCount: true }),
  );

  // Follows the auction read from the contract: the item page's item doesn't carry its auction
  auctionBids$ = this.itemWithAuction$.pipe(
    map((item) => item?.auction?.auctionId),
    distinctUntilChanged(),
    switchMap((auctionId) => auctionId ? this.dataSvc.watchAuctionBids(auctionId) : of([])),
  );

  name$ = this.item$.pipe(
    map((item: MarketItem) => item.attributes?.filter(attribute => attribute.k === 'Name')[0]?.v),
  );

  bidValue = new FormControl('', { nonNullable: true });

  auctionComplete = signal(false);
  /** Why the last bid wasn't sent, shown under the bid form */
  bidError = signal<string | null>(null);

  walletAddress$ = this.store.select(appStateSelectors.selectWalletAddress);

  constructor(
    private store: Store<GlobalState>,
    public web3Svc: Web3Service,
    public dataSvc: DataService,
    public utilSvc: UtilService,
  ) {}

  /** The lowest bid the contract will accept, in ETH, for the bid box */
  minimumBidEth(auction: Auction): string {
    return formatEther(getMinimumBid(auction));
  }

  /** Whether `address` has the highest bid, so a new bid from it tops that bid up */
  isTopBidder(auction: Auction, address: string | null | undefined): boolean {
    return !!address && BigInt(auction.amount || 0) > BigInt(0)
      && address.toLowerCase() === auction.bidder?.toLowerCase();
  }

  /** For the highest bidder: what a bid of the amount typed in would add to their current bid, in ETH */
  topUpEth(auction: Auction): string | null {
    const value = this.bidValue.value;
    if (!value) return null;
    try {
      const difference = bidWei(value) - BigInt(auction.amount);
      return difference > BigInt(0) ? formatEther(difference) : null;
    } catch {
      return null;
    }
  }

  hasReserve(auction: Auction): boolean {
    return BigInt(auction.reservePrice || 0) > BigInt(0);
  }

  private stillViewing(auction: Auction): boolean {
    const item = this.item();
    return !!item && item.hashId.toLowerCase() === auction.hashId.toLowerCase()
      && item.prevOwner?.toLowerCase() === auction.prevOwner?.toLowerCase()
      && sameAuction(auction, this.displayedAuction);
  }

  async submitAction(auction: Auction, settle = false): Promise<void> {
    if (this.submitting() || !this.stillViewing(auction)) return;
    if (this.confirmedAuction && sameAuction(this.confirmedAuction, auction)) {
      this.bidError.set('Waiting for the latest auction details.');
      return;
    }
    this.submitting.set(true);
    this.bidError.set(null);
    const item = this.item();
    const fn = settle ? 'settleAuction' : 'createBid';
    let notification: Notification | undefined;
    try {
      const wallet = this.web3Svc.captureWallet();
      const input = this.bidValue.value;
      let sendWei: bigint | null = null;
      if (!settle) {
        if (this.bidWallet) this.web3Svc.assertWallet(this.bidWallet);
        if (this.auctionComplete()) throw new Error('This auction has ended');
        if (wallet.address === auction.prevOwner?.toLowerCase()) throw new Error("You can't bid on your own auction");
        if (!input) throw new Error('Enter a bid');
        const total = bidWei(input);
        const minimum = getMinimumBid(auction);
        if (total < minimum) throw new Error(`The lowest bid is ${formatEther(minimum)} ETH`);
        sendWei = this.isTopBidder(auction, wallet.address) ? total - BigInt(auction.amount) : total;
      }

      notification = {
        id: this.utilSvc.createIdFromString(fn + item.hashId + auction.auctionId),
        timestamp: Date.now(), slug: item.slug, type: 'wallet', function: fn,
        hashId: item.hashId, tokenId: item.tokenId,
        value: settle ? null : Number(input),
      };
      this.store.dispatch(upsertNotification({ notification }));
      const hash = await this.web3Svc.submitAuctionAction(auction, wallet, sendWei,
        () => this.stillViewing(auction) && (settle || this.bidValue.value === input));
      if (!hash) throw new Error('Transaction failed');
      if (this.stillViewing(auction)) this.resetBid();
      notification = { ...notification, type: 'pending', hash };
      this.store.dispatch(upsertNotification({ notification }));
      const receipt = await this.web3Svc.pollReceipt(hash);
      if (this.stillViewing(auction)) this.confirmedAuction = auction;
      notification = { ...notification, type: 'complete', hash: receipt.transactionHash };
    } catch (error) {
      if (this.stillViewing(auction)) this.bidError.set(txErrorMessage(error));
      if (notification) notification = { ...notification, type: 'error', detail: error };
    } finally {
      if (notification) this.store.dispatch(upsertNotification({ notification }));
      this.submitting.set(false);
    }
  }

  editBid(): void {
    this.bidError.set(null);
    this.bidWallet = this.web3Svc.getCurrentAddress() ? this.web3Svc.captureWallet() : undefined;
  }

  resetBid(): void {
    this.bidWallet = undefined;
    this.bidValue.reset();
    this.bidError.set(null);
  }

  handleTimeLeft(timeLeft: any): void {
    this.auctionComplete.set(timeLeft.left <= 0);
  }

  nextAuction(): void {
    this.nextClicked.emit();
  }

  prevAuction(): void {
    this.prevClicked.emit();
  }
}
