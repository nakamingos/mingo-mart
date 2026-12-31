import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { erc721Abi } from 'viem';

import { AppConfigService } from '@/config/config.service';
import { EvmService } from '@/modules/evm/evm.service';
import { StorageService } from '@/modules/storage/storage.service';
import * as db from '@/modules/storage/models/db';

import { EMBLEM_VAULT_WRAPPER_ADDRESS_L1 } from './external-venues.constants';
import {
  bestListingsByItem,
  BestListing,
  diffListings,
  HistoricListing,
  historicOfferedEvents,
  isNewOffer,
  offeredEvent,
  OpenSeaListing,
  OPENSEA_API_BASE,
  OPENSEA_EMBLEM_COLLECTION_SLUG,
  OpenSeaOrder,
  parseFulfillment,
  parseHistoricListing,
  parseOpenSeaListing,
  SEAPORT_ADDRESS,
  withdrawnEvent,
} from './opensea-listings';

const VENUE: db.EventVenue = 'opensea';
/** 200 a page is OpenSea's most; the whole collection had 48 listings when this was written */
const PAGE_SIZE = 200;
const MAX_PAGES = 50;

/**
 * Keeps OpenSea listings of Emblem-wrapped items in the listings table (venue 'opensea'), and
 * records "Offered" / "Offer Withdrawn" events for them. OpenSea listings are off-chain orders,
 * so every minute this reads the collection's active listings from OpenSea's API and saves
 * the differences. Sales are already recorded from the chain (ExternalVenuesService).
 *
 * Only runs with OPENSEA_LISTINGS=1, an OPENSEA_API_KEY, on mainnet: the live indexer only.
 */
@Injectable()
export class OpenSeaListingsService implements OnModuleInit, OnModuleDestroy {

  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private previousSnapshotWasEmpty = false;
  /** When each order we've seen expires (unix seconds), to time "Offer Withdrawn" for expired ones */
  private endTimes = new Map<string, number>();

  constructor(
    private readonly configSvc: AppConfigService,
    private readonly storageSvc: StorageService,
    private readonly evmSvc: EvmService,
  ) {}

  get enabled(): boolean {
    return !!this.configSvc.features.openseaListings
      && !!this.configSvc.opensea?.apiKey
      && this.configSvc.chain.chainIdL1 === 1;
  }

  onModuleInit() {
    if (!this.enabled) return;
    const minutes = this.configSvc.opensea.syncMinutes;
    Logger.log(`OpenSea listings sync every ${minutes} min`, 'OpenSeaListingsService');
    setTimeout(() => this.sync(), 30_000);
    this.timer = setInterval(() => this.sync(), minutes * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass: fetch, compare with what's saved, save the differences */
  async sync(): Promise<void> {
    if (this.running) return;
    this.running = true;
    const confirmEmpty = this.previousSnapshotWasEmpty;
    this.previousSnapshotWasEmpty = false;
    try {
      const listings = await this.fetchActiveListings();
      if (!listings) return; // OpenSea didn't answer in full: change nothing
      this.previousSnapshotWasEmpty = listings.length === 0;

      for (const listing of listings) this.endTimes.set(listing.orderHash, listing.endTime);

      const wrapper = EMBLEM_VAULT_WRAPPER_ADDRESS_L1;
      const tokenIds = [...new Set(listings.map((listing) => listing.tokenId))];
      const wraps = await this.storageSvc.getActiveWraps(wrapper, { tokenIds });
      const now = Date.now();
      const best = bestListingsByItem(listings, wraps, wrapper, Math.floor(now / 1000));
      const stored = await this.storageSvc.getListingsByVenue(VENUE);

      // An empty answer while we have listings is more likely an OpenSea hiccup than every
      // listing ending at once: leave them until the next pass agrees
      if (this.previousSnapshotWasEmpty && !confirmEmpty && stored.length) {
        Logger.warn('OpenSea returned no listings; waiting for a second complete empty snapshot', 'OpenSeaListingsService');
        return;
      }

      // Keep expiry times for orders still in the feed or saved for any item in a vault.
      const orderHashes = new Set([...listings.map(order => order.orderHash), ...stored.map(order => order.txHash)]);
      for (const hash of this.endTimes.keys()) {
        if (!orderHashes.has(hash)) this.endTimes.delete(hash);
      }

      const diff = diffListings(best, stored);
      let changes = 0;

      // Only publish new offers, using the existing seller, price and timing rules.
      for (const { best: item, stored: previous } of [
        ...diff.added.map(best => ({ best, stored: null })),
        ...diff.changed,
      ]) {
        const last = await this.storageSvc.getLatestEvent(item.hashId, 'HashOffered', VENUE);
        const event = isNewOffer(last, item.listing.maker, item.listing.price, new Date(now))
          ? offeredEvent(item) : null;
        if (await this.saveListing(item, previous?.txHash ?? null, item.listing.createdAt, event)) changes++;
      }

      // Same seller and price, new order: keep the original listing time.
      for (const { best: item, stored: saved } of diff.relisted) {
        if (await this.saveListing(item, saved.txHash, new Date(saved.createdAt), null)) changes++;
      }

      if (diff.removed.length) {
        const removedWraps = await this.storageSvc.getActiveWraps(wrapper, { hashIds: diff.removed.map(l => l.hashId) });
        const wrapByItem = new Map(removedWraps.map(wrap => [wrap.hashId, wrap]));

        for (const saved of diff.removed) {
          const ended = await this.endedWithoutSale(saved, wrapByItem.get(saved.hashId));
          if (ended === null) continue; // Retry the holder check on the next pass.
          const endTime = this.endTimes.get(saved.txHash);
          const at = endTime && endTime * 1000 <= now ? new Date(endTime * 1000) : new Date(now);
          const event = ended ? withdrawnEvent(saved, at) : null;
          if (await this.storageSvc.applyOpenSeaListingChange(saved.hashId, saved.txHash, null, event)) changes++;
        }
      }
      if (changes) {
        Logger.log(
          `OpenSea listings: ${best.size} live, ${changes} changes saved`,
          'OpenSeaListingsService',
        );
      }
    } catch (error: any) {
      Logger.error(`OpenSea listings sync failed: ${error?.message || error}`, 'OpenSeaListingsService');
    } finally {
      this.running = false;
    }
  }

  /** Every active listing in OpenSea's Emblem ethscriptions collection, or null if any page failed */
  private async fetchActiveListings(): Promise<OpenSeaListing[] | null> {
    const listings: OpenSeaListing[] = [];
    let next: string | null = null;

    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL(`${OPENSEA_API_BASE}/listings/collection/${OPENSEA_EMBLEM_COLLECTION_SLUG}/all`);
      url.searchParams.set('limit', String(PAGE_SIZE));
      if (next) url.searchParams.set('next', next);

      const response = await fetch(url, {
        headers: { 'x-api-key': this.configSvc.opensea.apiKey!, accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (!response.ok) {
        const retryAfter = response.headers.get('retry-after');
        Logger.warn(
          `OpenSea listings request failed: ${response.status}${retryAfter ? ` (retry after ${retryAfter}s)` : ''}`,
          'OpenSeaListingsService',
        );
        return null;
      }

      const body = await response.json();
      if (!Array.isArray(body?.listings) || (body.next != null && typeof body.next !== 'string')) {
        Logger.warn('OpenSea listings response is incomplete', 'OpenSeaListingsService');
        return null;
      }

      for (const raw of body.listings) {
        const listing = parseOpenSeaListing(raw);
        if (listing) listings.push(listing);
      }
      next = body.next ?? null;
      if (!next) return listings;
    }

    Logger.warn(`OpenSea listings: more than ${MAX_PAGES} pages, skipping this pass`, 'OpenSeaListingsService');
    return null;
  }

  /** The order behind an item's saved listing, from OpenSea, for one buyer (OpenSeaController) */
  async getOrder(hashId: string, buyer: string): Promise<OpenSeaOrder | 'ended' | 'unavailable'> {
    if (!this.configSvc.opensea?.apiKey || this.configSvc.chain.chainIdL1 !== 1) return 'unavailable';
    try {
      // Only orders for our own items: this uses our API key's allowance
      const listing = await this.storageSvc.getListing(hashId, VENUE);
      if (!listing) return 'ended';

      const response = await fetch(`${OPENSEA_API_BASE}/listings/fulfillment_data`, {
        method: 'POST',
        headers: { 'x-api-key': this.configSvc.opensea.apiKey, accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          listing: { hash: listing.txHash, chain: 'ethereum', protocol_address: SEAPORT_ADDRESS },
          fulfiller: { address: buyer },
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        const reason = (await response.text()).slice(0, 200);
        Logger.warn(`OpenSea order for ${hashId}: ${response.status} ${reason}`, 'OpenSeaListingsService');
        // Its answers for an order that was filled, cancelled or never existed
        return [400, 404, 409].includes(response.status) ? 'ended' : 'unavailable';
      }
      return parseFulfillment(await response.json()) ?? 'unavailable';
    } catch (error: any) {
      Logger.warn(`OpenSea order for ${hashId} failed: ${error?.message || error}`, 'OpenSeaListingsService');
      return 'unavailable';
    }
  }

  private saveListing(item: BestListing, expectedOrderHash: string | null, createdAt: Date, event: db.Event | null) {
    const { listing } = item;
    return this.storageSvc.applyOpenSeaListingChange(item.hashId, expectedOrderHash, {
      createdAt,
      txHash: listing.orderHash,
      minValue: listing.price.toString(),
      listedBy: listing.maker,
    }, event);
  }

  /**
   * One-time: "Offered" events for past listings of our wrapped items (every wrap, unwrapped ones
   * included), from OpenSea's events API since `sinceSeconds` (its history starts around Sept 2024).
   * Run it before the live sync's first pass. Returns how many events were added (or would be).
   */
  async backfillHistory(sinceSeconds: number, dryRun = false): Promise<number> {
    const listings: HistoricListing[] = [];
    let next: string | null = null;
    for (let page = 0; ; page++) {
      const url = new URL(`${OPENSEA_API_BASE}/events/collection/${OPENSEA_EMBLEM_COLLECTION_SLUG}`);
      url.searchParams.set('event_type', 'listing');
      url.searchParams.set('after', String(sinceSeconds));
      url.searchParams.set('limit', '50');
      if (next) url.searchParams.set('next', next);

      const response = await fetch(url, {
        headers: { 'x-api-key': this.configSvc.opensea.apiKey!, accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
      if (response.status === 429) {
        const wait = Number(response.headers.get('retry-after') ?? 10);
        Logger.warn(`OpenSea history: rate limited, waiting ${wait}s`, 'OpenSeaListingsService');
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        page--;
        continue;
      }
      if (!response.ok) throw new Error(`OpenSea events request failed: ${response.status}`);

      const body: any = await response.json();
      for (const raw of body?.asset_events ?? []) {
        const listing = parseHistoricListing(raw);
        if (listing) listings.push(listing);
      }
      next = body?.next ?? null;
      if (page % 20 === 0) Logger.log(`OpenSea history: ${listings.length} listings read (page ${page + 1})`, 'OpenSeaListingsService');
      if (!next) break;
      await new Promise((resolve) => setTimeout(resolve, 700));
    }

    const tokenIds = [...new Set(listings.map((listing) => listing.tokenId))];
    const wraps: { hashId: string; wrapperTokenId: string }[] = [];
    for (let i = 0; i < tokenIds.length; i += 200) {
      wraps.push(...await this.storageSvc.getWrapsByTokenIds(EMBLEM_VAULT_WRAPPER_ADDRESS_L1, tokenIds.slice(i, i + 200)));
    }
    const events = historicOfferedEvents(listings, wraps, EMBLEM_VAULT_WRAPPER_ADDRESS_L1);
    Logger.log(
      `OpenSea history: ${listings.length} listings, ${events.length} "Offered" for ${new Set(events.map((e) => e.hashId)).size} items${dryRun ? ' (dry run)' : ''}`,
      'OpenSeaListingsService',
    );
    if (!dryRun) {
      for (let i = 0; i < events.length; i += 500) await this.storageSvc.addOffchainEvents(events.slice(i, i + 500));
    }
    return events.length;
  }

  /**
   * Whether a listing that's gone was cancelled or expired, rather than ended by the item moving:
   * the seller still holds the wrapper NFT (checked on-chain) and the item is still in its vault.
   * A sale or transfer is recorded from the chain instead.
   */
  private async endedWithoutSale(
    saved: db.Listing,
    wrap: { wrapperTokenId: string; vaultAddress: string | null; owner: string | null } | undefined,
  ): Promise<boolean | null> {
    if (!wrap?.vaultAddress || wrap.owner !== wrap.vaultAddress) return false;
    try {
      const holder = await this.evmSvc.publicClientL1.readContract({
        authorizationList: undefined, // required by viem types without strict mode
        address: EMBLEM_VAULT_WRAPPER_ADDRESS_L1,
        abi: erc721Abi,
        functionName: 'ownerOf',
        args: [BigInt(wrap.wrapperTokenId)],
      });
      return holder.toLowerCase() === saved.listedBy.toLowerCase();
    } catch (error: any) {
      Logger.warn(`Could not check the holder of wrapper token ${wrap.wrapperTokenId}: ${error?.message || error}`, 'OpenSeaListingsService');
      return null;
    }
  }
}
