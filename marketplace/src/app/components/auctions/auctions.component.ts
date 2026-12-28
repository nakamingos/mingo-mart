import { Component, computed, DestroyRef, effect, inject, input, output, signal, untracked, ChangeDetectionStrategy } from '@angular/core';


import { LazyImageModule } from '@/modules/lazy-image.module';

import { DataService } from '@/services/data.service';
import { ImageService } from '@/services/image.service';

import { MarketItem } from '@/models/db';

import { AuctionComponent } from './auction/auction.component';
import { isLiveAuction } from '@/constants/live-auction';
import { Collection } from '@/models/data.state';

@Component({
  selector: 'app-auctions',
  standalone: true,
  imports: [
    LazyImageModule,
    AuctionComponent
],
  templateUrl: './auctions.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./auctions.component.scss']
})
export class AuctionsComponent {

  auctions = input<MarketItem[] | null | undefined>();
  auctionImage = output<string | null>();
  /** The item shown in the banner, so double-clicking it there opens it */
  auctionHashId = output<string | null>();

  collection = input<Collection | null | undefined>();

  activeAuction = signal<MarketItem | null>(null);

  /** Ticks every 10 seconds, so an auction that runs out stops counting as live */
  private now = signal(Date.now());

  /** How many of the auctions are live (see isLiveAuction) */
  liveCount = computed(() => {
    const now = this.now();
    return (this.auctions() ?? []).filter((item) => isLiveAuction(item, now)).length;
  });
  activeAuctionIndex = signal(0);

  constructor(
    public dataSvc: DataService,
    public imageSvc: ImageService
  ) {

    const ticker = setInterval(() => this.now.set(Date.now()), 10_000);
    inject(DestroyRef).onDestroy(() => clearInterval(ticker));

    effect(async () => {
      const auctions = this.auctions();
      // console.log({auctions});
      if (!auctions?.length) return;

      untracked(async () => {
        const index = this.activeAuctionIndex();
        const auction = auctions[index];
        if (!auction || !auction.sha) return;

        await this.showAuction(auction);
      });
    });

  }

  async nextAuction() {
    const auctions = this.auctions();
    if (!auctions?.length) return;
    this.activeAuctionIndex.set(this.activeAuctionIndex() === auctions.length - 1 ? 0 : this.activeAuctionIndex() + 1);

    const auction = auctions[this.activeAuctionIndex()];
    if (!auction || !auction.sha) return;

    await this.showAuction(auction);
  }

  async prevAuction() {
    const auctions = this.auctions();
    if (!auctions?.length) return;
    this.activeAuctionIndex.set(this.activeAuctionIndex() === 0 ? auctions.length - 1 : this.activeAuctionIndex() - 1);

    const auction = auctions[this.activeAuctionIndex()];
    if (!auction || !auction.sha) return;

    await this.showAuction(auction);
  }

  private imageRequest = 0;

  /** Shows `auction` as the active one, and its image in the banner */
  private async showAuction(auction: MarketItem): Promise<void> {
    const request = ++this.imageRequest;
    const image = await this.imageSvc.fetchSupportedImageBySha(auction.sha);
    if (request !== this.imageRequest) return;
    const imageUrl = URL.createObjectURL(new Blob([image]));
    this.auctionImage.emit(imageUrl);
    this.auctionHashId.emit(auction.hashId);
    this.activeAuction.set(auction);
  }
}
