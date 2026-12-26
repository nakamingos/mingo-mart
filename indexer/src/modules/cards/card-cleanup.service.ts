import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';

import { AppConfigService } from '@/config/config.service';
import { StorageService } from '@/modules/storage/storage.service';

const CLEAN_EVERY_MS = 24 * 60 * 60 * 1000;
const FIRST_CLEAN_AFTER_MS = 5 * 60 * 1000;

/** Cards made (or made again) more recently than this are kept */
const KEEP_FOR_MS = 7 * 24 * 60 * 60 * 1000;

/** How many items to look up, and how many cards to delete, at a time */
const BATCH_SIZE = 100;

/** An item's default card. X's (-x) and X chat's (-xchat), and collections' cards, don't match. */
const DEFAULT_ITEM_CARD = /^details-(0x[0-9a-f]{64})\.png$/i;

/**
 * Deletes link preview cards nobody needs any more, shortly after start and once a day. Bots have
 * hundreds made a day, and each one's row in storage.objects counts towards the database's size.
 * Only an item's default card goes, when it's over a week old and the item has never sold: posts on
 * X use X's own cards, and older sales posts use the default card of the item that sold. A deleted
 * card is made again the next time someone asks for it.
 *
 * Mainnet only: Sepolia shares the storage bucket.
 */
@Injectable()
export class CardCleanupService implements OnModuleInit, OnModuleDestroy {

  private firstRun: ReturnType<typeof setTimeout> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
  ) {}

  onModuleInit() {
    if (this.configSvc.chain.chainIdL1 !== 1) return;
    this.firstRun = setTimeout(() => this.clean(), FIRST_CLEAN_AFTER_MS);
    this.timer = setInterval(() => this.clean(), CLEAN_EVERY_MS);
  }

  onModuleDestroy() {
    if (this.firstRun) clearTimeout(this.firstRun);
    if (this.timer) clearInterval(this.timer);
  }

  /** Deletes the cards that can go. Stops at the first error; the next day's run picks up the rest. */
  async clean(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let deleted = 0;
    try {
      const old = await this.storageSvc.getCardImagesMadeBefore(new Date(Date.now() - KEEP_FOR_MS));
      const cards = old.filter((name) => DEFAULT_ITEM_CARD.test(name));

      for (let i = 0; i < cards.length; i += BATCH_SIZE) {
        const batch = cards.slice(i, i + BATCH_SIZE);
        const hashIdOf = (name: string) => name.match(DEFAULT_ITEM_CARD)[1].toLowerCase();
        const neverSold = new Set(await this.storageSvc.getNeverSold([...new Set(batch.map(hashIdOf))]));
        const unneeded = batch.filter((name) => neverSold.has(hashIdOf(name)));
        if (unneeded.length) deleted += await this.storageSvc.removeCardImages(unneeded);
      }
      Logger.log(`Deleted ${deleted} of ${old.length} link preview cards over a week old`, 'CardCleanupService');
    } catch (error: any) {
      Logger.error(`Card cleanup failed after deleting ${deleted}: ${error?.message || error}`, 'CardCleanupService');
    } finally {
      this.running = false;
    }
    return deleted;
  }
}
