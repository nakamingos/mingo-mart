import { verifyVault, type VaultSelection, type VaultMember } from '@/utils/vault-transfer';
import { staticImageUrl } from '@/utils/static-image-url';
import { Inject, Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';

import { Store } from '@ngrx/store';
import { Actions, ofType } from '@ngrx/effects';

import { createClient, RealtimeChannel, RealtimePostgresUpdatePayload, RealtimePostgresInsertPayload } from '@supabase/supabase-js'

import { Observable, of, from, fromEvent, forkJoin, firstValueFrom, EMPTY, timer, merge, filter, share, shareReplay, startWith, catchError, auditTime, debounceTime, exhaustMap, expand, map, reduce, switchMap, tap, distinctUntilChanged, ReplaySubject, Subject, defer, retry, take, timeout } from 'rxjs';

import { Web3Service } from '@/services/web3.service';
import { AttributesService } from '@/services/attributes.service';

import { EventType, EventVenue, GlobalConfig, GlobalState } from '@/models/global-state';
import { Event, ExternalListing, Listing, MarketItem } from '@/models/db';
import { getExternalEscrow } from '@/constants/escrow-venues';
import { MarketState } from '@/models/market.state';
import { CommentWithReplies } from '@/models/comment';
import { Collection, CollectionStats, TopSale } from '@/models/data.state';
import { HomeActivityKind, HomeData, HomeSale, OutsideInscription } from '@/models/home';
import { WalletProfile } from '@/models/profile';
import { WalletEvent, WalletEventKind } from '@/models/wallet-activity';
import { SortOption } from '@/models/sorts.model';
import { COLLECTION_GROUPS, groupCollection, isGroupSlug } from '@/constants/collection-groups';
import type { OpenSeaListingRow } from '@/utils/opensea-purchase';

import * as dataStateActions from '@/state/data/data-state.actions';
import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import { selectMarketType } from '@/state/market/market-state.selectors';
import { upsertNotification } from '@/state/notification/notification.actions';

import { environment } from '@environments/environment';

const ETHSCRIPTIONS_API = 'https://api.ethscriptions.com';
const CONSENSUS_BATCH_SIZE = 50;
/** Floored's keyless copy of api.ethscriptions.com (the same open-source API), when that one's down */
const FLOORED_ETHSCRIPTIONS_API = 'https://ethscriptions-api.flooredape.io';

interface ConsensusApiItem {
  transaction_hash: string;
  current_owner: string;
  previous_owner: string | null;
  ethscription_number?: number | string | null;
}

interface ConsensusApiPage {
  result?: ConsensusApiItem[];
  pagination?: { has_more: boolean; page_key: string };
}

type MarketRowChange = { kind: 'listing'; hashId: string } | { kind: 'bid' | 'subscribed' };

const supabaseUrl = environment.supabaseUrl;
const supabaseKey = environment.supabaseKey;
const supabase = createClient(supabaseUrl, supabaseKey);

@Injectable({
  providedIn: 'root'
})
export class DataService {

  public suffix: string = environment.chainId === 1 ? '' : '_sepolia';
  staticUrl = environment.staticUrl;
  imageUrl(sha: string): string { return staticImageUrl(this.staticUrl, sha); }
  escrowAddress = environment.marketAddress;

  private channelCount = 0;
  private readonly browserResume$ = merge(
    fromEvent(document, 'visibilitychange'), fromEvent(window, 'online'), fromEvent(window, 'pageshow'),
  ).pipe(filter(() => !document.hidden), map(() => undefined), share());

  walletAddress$ = this.store.select(state => state.appState.walletAddress);

  constructor(
    @Inject(Web3Service) private web3Svc: Web3Service,
    private store: Store<GlobalState>,
    private http: HttpClient,
    private attributesSvc: AttributesService,
    private actions$: Actions,
  ) {

    // Listen for blocks and set indexer block
    this.listenForBlocks().pipe(
      tap((blockNumber) => {
        this.store.dispatch(appStateActions.setIndexerBlock({ indexerBlock: blockNumber }));
      }),
    ).subscribe();

    // Fetch current ETH/USD price and store it
    this.fetchUSDPrice().pipe(
      tap((res) => this.store.dispatch(dataStateActions.setUsd({ usd: res }))),
    ).subscribe();
  }

  /**
   * Opens a realtime channel with its own name. If a name is already in use, Supabase returns the
   * existing channel, then throws when another database listener is added to it.
   * The name is only a label: the listeners decide which changes arrive.
   * @param name Start of the channel name
   */
  private openChannel(name: string): RealtimeChannel {
    return supabase.channel(`${name}-${++this.channelCount}`);
  }

  /**
   * Sets up real-time listener for global config changes
   */
  fetchGlobalConfig(): Observable<GlobalConfig> {
    const initial$ = from(
      supabase
        .from('_global_config')
        .select('*')
        .eq('network', environment.chainId)
        .limit(1)
    ).pipe(
      map(({ data }) => {
        const config = data?.[0];
        if (!config) return null;
        if (environment.standalone) {
          config.defaultCollection = environment.defaultCollection;
        }
        return config;
      }),
    );

    const changes$ = new Observable(subscriber => {
      const channel = this.openChannel('_global_config')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: '_global_config',
            filter: `network=eq.${environment.chainId}`
          },
          payload => subscriber.next((payload as any).new)
        )
        .subscribe();

      return () => channel.unsubscribe();
    });

    return merge(
      initial$,
      changes$.pipe(switchMap(() => initial$))
    ).pipe(
      filter(config => !!config),
      // tap((config) => console.log('fetchGlobalConfig', config)),
    );
  }

  /**
   * Sets up real-time listener for new blocks
   */
  listenForBlocks(): Observable<number> {
    const latest$ = defer(() => from(supabase
      .from('blocks')
      .select('blockNumber')
      .eq('network', environment.chainId)
    )).pipe(
      filter(({ error }) => !error),
      map(({ data }) => data?.[0]?.blockNumber ?? 0),
      catchError(() => EMPTY),
    );

    return new Observable<number | null>(subscriber => {
      const channel = this.openChannel('blocks')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'blocks'
          },
          (payload: any) => {
            if (payload.new.network !== environment.chainId) return;
            subscriber.next(payload.new.blockNumber);
          }
        )
        .subscribe(status => {
          if (status === 'SUBSCRIBED') subscriber.next(null);
        });

      return () => channel.unsubscribe();
    }).pipe(
      startWith(null),
      switchMap(block => block === null ? latest$ : of(block)),
      distinctUntilChanged(),
      share()
    );
  }

  ////////////////////////////////////////////////////////
  // OWNED ///////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches market items owned by an address
   * @param address Owner address
   * @param slug Collection slug
   */
  fetchOwned(
    address: string,
    slug: string,
  ): Observable<MarketItem[]> {
    if (!address) return of([]);
    address = address.toLowerCase();

    if (isGroupSlug(slug)) {
      // A collection group's: its collections' Owned grids, keeping the group's items
      const groupFetch$ = this.fetchAllRows(
        'fetch_group_owned_with_listings_and_bids',
        { address, p_group: slug }
      ).pipe(
        map((res: any[]) => res.map((item: any) => this.mapOwnedItem(item, address))),
        switchMap((items) => this.withItemCollections(items)),
      );
      return this.groupMembers(slug).pipe(
        switchMap((slugs) => this.refetchOnOwnedChanges(groupFetch$, address, slugs)),
      );
    }

    const fetch$ = this.fetchAllRows(
      'fetch_ethscriptions_owned_with_listings_and_bids' + this.suffix,
      { address, collection_slug: slug }
    ).pipe(
      map((res: any[]) => res.map((item: any) => this.mapOwnedItem(item, address))),
      switchMap((res: any) => this.attributesSvc.addAttributes(slug, res)),
    ) as Observable<MarketItem[]>;

    return this.refetchOnOwnedChanges(fetch$, address, [slug]);
  }

  ////////////////////////////////////////////////////////
  // COLLECTION GROUPS ///////////////////////////////////
  ////////////////////////////////////////////////////////

  /** Each collection group's collections (fetch_collection_groups), once fetched */
  private groupMembers$ = new ReplaySubject<Map<string, string[]>>(1);

  /**
   * The collection groups (sub100, sub1k …) as Collections, smallest first, with their sizes and
   * banner previews. None off mainnet (there are no early ethscriptions on Sepolia).
   */
  fetchCollectionGroups(): Observable<Collection[]> {
    if (this.suffix) {
      this.groupMembers$.next(new Map());
      return of([]);
    }
    return defer(() => from(supabase.rpc('fetch_collection_groups'))).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        const bySlug = new Map<string, any>((res.data ?? []).map((group: any) => [group.slug, group]));
        return COLLECTION_GROUPS
          .filter((look) => bySlug.has(look.slug))
          .map((look, i) => groupCollection(look, bySlug.get(look.slug), -(i + 1)));
      }),
      retry({ count: 2, delay: 1000 }),
      catchError((err) => {
        console.warn('Failed to fetch collection groups', err);
        return of([] as Collection[]);
      }),
      tap((groups) => this.groupMembers$.next(new Map(groups.map((group) => [group.slug, group.group?.slugs ?? []])))),
    );
  }

  /** A collection group's collections, once the groups are fetched */
  private groupMembers(group: string): Observable<string[]> {
    return this.groupMembers$.pipe(
      take(1),
      map((members) => members.get(group) ?? []),
    );
  }

  /** Fires (at most every 3 seconds) when an item in one of a group's collections changes */
  private watchGroup(group: string): Observable<void> {
    return this.groupMembers(group).pipe(
      switchMap((slugs) => merge(...slugs.map((slug) => this.ethscriptionRowChanges(slug)))),
      debounceTime(3000),
      map(() => undefined),
    );
  }

  /**
   * A group's items, each with its own collection (for its image background, as on the wallet
   * page). Attributes aren't loaded: they're per collection.
   */
  private withItemCollections(items: MarketItem[]): Observable<MarketItem[]> {
    return this.store.select(dataStateSelectors.selectCollections).pipe(
      filter((collections) => collections.length > 0),
      take(1),
      map((collections) => {
        const bySlug = new Map(collections.map((collection) => [collection.slug, collection]));
        return items.map((item) => ({ ...item, collection: bySlug.get(item.slug) ?? item.collection }));
      }),
    );
  }

  /**
   * Fetches market items owned by an address in every active collection (the wallet page), with
   * when the address got each one (receivedAt). Each collection's items are the same as its Owned
   * grid's; attributes aren't loaded. Refetches when an item in one of `slugs` moves to or from the
   * address, or one it shows changes, as an Owned grid does for its collection.
   * @param address Owner address
   * @param slugs The active collections
   */
  fetchOwnedAllCollections(address: string, slugs: string[]): Observable<MarketItem[]> {
    if (!address) return of([]);
    address = address.toLowerCase();

    const fetch$ = this.fetchAllRows(
      'fetch_ethscriptions_owned_all_collections' + this.suffix,
      { address }
    ).pipe(
      map((rows) => rows.map((item) => this.mapOwnedItem(item, address))),
    );

    return this.refetchOnOwnedChanges(fetch$, address, slugs);
  }

  /**
   * An owned-items fetch, then again whenever an item in the collections changes that's this
   * address's business: it moved to or from the address, or the address's items include it (an
   * escrowed listing that sold moves from the market to the buyer). Other items' changes are
   * ignored: a big wallet's refetch is heavy, and the database is small.
   */
  private refetchOnOwnedChanges(fetch$: Observable<MarketItem[]>, address: string, slugs: string[]): Observable<MarketItem[]> {
    let shown = new Set<string>();
    const concerns = (row: any) =>
      row?.owner?.toLowerCase() === address
      || row?.prevOwner?.toLowerCase() === address
      || shown.has(row?.hashId?.toLowerCase());

    // A local receipt can arrive ahead of the indexer.
    const ownTransaction$ = this.actions$.pipe(
      ofType(upsertNotification),
      filter(({ notification }) => notification.type === 'complete'
        && [notification.hashId, ...(notification.hashIds ?? [])].some((hashId) => !!hashId && shown.has(hashId.toLowerCase()))),
      switchMap(() => timer(2000, 4000).pipe(take(3))),
    );

    let pendingRefresh = false;
    const read = () => {
      pendingRefresh = false;
      return fetch$.pipe(
        catchError(error => {
          console.warn('Could not refresh wallet items', error);
          return of(null);
        }),
      );
    };
    return merge(
      merge(...slugs.map((slug) => this.ethscriptionRowChanges(slug))).pipe(filter(concerns)),
      this.watchWalletVaultChanges(address),
      this.marketRowChanges$.pipe(filter(change => change.kind === 'subscribed'
        || (change.kind === 'listing' && shown.has(change.hashId)))),
      this.browserResume$,
      ownTransaction$,
    ).pipe(
      auditTime(3000),
      startWith(undefined),
      tap(() => pendingRefresh = true),
      // A large wallet can take several requests. Finish the read and run one follow-up for any
      // changes received in the meantime instead of cancelling or queuing each change.
      exhaustMap(() => defer(read).pipe(expand(() => pendingRefresh ? defer(read) : EMPTY))),
      filter((items): items is MarketItem[] => items !== null),
      tap(items => shown = new Set(items.map(item => item.hashId.toLowerCase()))),
      distinctUntilChanged((before, after) => JSON.stringify(before) === JSON.stringify(after)),
    );
  }

  private readonly walletVaultChanges = new Map<string, Observable<void>>();
  private watchWalletVaultChanges(address: string): Observable<void> {
    if (!this.walletVaultChanges.has(address)) {
      const channel$ = new Observable<void>(subscriber => {
        // The indexer writes one movement event per item in the vault in the same transaction as
        // the wrapper holder update. Both endpoints need to see it, even with an empty Owned grid.
        const onMovement = ({ new: row }: { new: Record<string, unknown> }) => {
          if (row['venue'] === 'emblem-vault') subscriber.next();
        };
        const channel = this.openChannel(`wallet_vaults__${address}`)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' + this.suffix, filter: `from=eq.${address}` }, onMovement)
          .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events' + this.suffix, filter: `to=eq.${address}` }, onMovement)
          .subscribe(status => {
            if (status === 'SUBSCRIBED') subscriber.next();
          });
        return () => {
          this.walletVaultChanges.delete(address);
          void supabase.removeChannel(channel);
        };
      }).pipe(share());
      this.walletVaultChanges.set(address, channel$);
    }
    return this.walletVaultChanges.get(address)!;
  }

  /** The most rows the API returns for one request (supabase/config.toml api.max_rows) */
  private readonly maxRows = 2000;

  /**
   * Every row of a set-returning RPC, fetched maxRows at a time, so big wallets aren't cut off.
   * The function must order its rows. A failed request (e.g. a statement timeout while the
   * database is cold) is tried twice more before giving up.
   */
  private fetchAllRows(fn: string, args: Record<string, unknown>): Observable<any[]> {
    const fetchPage = (start: number) => defer(() => from(
      supabase.rpc(fn, args).range(start, start + this.maxRows - 1)
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return (res.data ?? []) as any[];
      }),
      retry({ count: 2, delay: 1000 }),
    );

    return fetchPage(0).pipe(
      expand((rows, i) => rows.length === this.maxRows ? fetchPage((i + 1) * this.maxRows) : EMPTY),
      reduce((all, rows) => [...all, ...rows], [] as any[]),
    );
  }

  /** One row of an owned-items RPC as a MarketItem, from the point of view of its owner */
  private mapOwnedItem(item: any, address: string): MarketItem {
    const ethscription = item.ethscription;
    // 'escrow' is set when an escrow contract holds the item for this address; 'listing' is
    // that contract's venue's listing. 'wrap' is set when this address holds the wrapper of
    // an item that's wrapped (e.g. in an Emblem vault); 'listing' is then its OpenSea listing.
    const isEscrowed =
      ethscription.ethscription.owner === environment.marketAddress
      && ethscription.ethscription.prevOwner === address;
    // Our auction house is an escrow contract too, but not another market
    const isAuctioned = ethscription.escrow?.venue === 'mingomart-auction';
    const escrowVenue = isAuctioned ? null : (ethscription.escrow?.venue ?? null);
    const venueListing = ethscription.listing ? ethscription.listing[0] : null;
    const wrap: MarketItem['wrap'] = ethscription.wrap ?? null;
    return {
      ...ethscription.ethscription,
      wrap,
      listing: isEscrowed ? venueListing : null,
      externalListing: !isEscrowed && (escrowVenue || wrap) && venueListing
        ? { ...venueListing, bundleSize: wrap?.bundleSize }
        : null,
      escrowVenue: isEscrowed ? null : escrowVenue,
      bid: ethscription.bid ? ethscription.bid[0] : null,
      auction: ethscription.auction ?? null,
      isAuctioned,
      isEscrowed,
      isBridged:
        ethscription.ethscription.owner === environment.bridgeAddress
        && ethscription.ethscription.prevOwner === address,
      receivedAt: ethscription.receivedAt ?? null,
      cost: ethscription.cost ?? null,
      lastSale: ethscription.lastSale ?? null,
      collectionFloor: ethscription.collectionFloor ?? null,
      position: ethscription.position ?? null,
      groupNumber: ethscription.ethscriptionNumber ?? null,
      attributes: [],
    };
  }

  /**
   * Fetches missed events for an address from a specific block
   * @param address User address
   * @param fromBlock Starting block number
   */
  fetchMissedEvents(address: string, fromBlock: number): Observable<Event[]> {
    address = address.toLowerCase();

    const request = supabase
      .from('events' + this.suffix)
      .select(`
        *,
        ethscriptions${this.suffix}(tokenId,slug)
      `)
      .gte('blockNumber', fromBlock)
      .or(`from.eq.${address},to.eq.${address}`)
      .eq('type', 'HashBought');

    return from(request).pipe(
      map(res => res.data as any[]),
      map((res: any[]) => res.map((item: any) => {
        const collection = item[`ethscriptions${this.suffix}`];
        delete item[`ethscriptions${this.suffix}`];
        return {
          ...item,
          ...collection,
        };
      })),
    );
  }

  ////////////////////////////////////////////////////////
  // MARKET DATA /////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches market data for a collection
   * @param slug Collection slug
   */
  fetchMarketData(slug: string): Observable<MarketItem[]> {
    if (!slug) return of([]);
    const group = isGroupSlug(slug);

    const rpcFetch$ = defer(() => from(
      group
        ? supabase.rpc('fetch_group_with_listings_and_bids', { p_group: slug })
        : supabase.rpc(
          'fetch_ethscriptions_with_listings_and_bids' + this.suffix,
          { collection_slug: slug }
        )
    )).pipe(
      map(({ data, error }) => {
        if (error) throw error;
        return data ?? [];
      }),
      retry({ count: 2, delay: 1000 }),
      map((res: any[]) => res.map((item: any) => {
        return {
          ...item.ethscription.ethscription,
          listing: item.ethscription.listing ? item.ethscription.listing[0] : null,
          bid: item.ethscription.bid ? item.ethscription.bid[0] : null,
          auction: item.ethscription.auction ? item.ethscription.auction[0] : null,
          // A listing on another market Mingo Mart can buy from, or on OpenSea (the database only returns those)
          externalListing: item.ethscription.externalListing ?? null,
          lastSale: item.ethscription.lastSale ?? null,
          holder: item.ethscription.holder ?? null,
          lastSoldAt: item.ethscription.lastSoldAt ?? null,
          lastTransferredAt: item.ethscription.lastTransferredAt ?? null,
          // A collection group's items: their place in ethscription number order, and their number
          position: item.ethscription.position ?? null,
          groupNumber: item.ethscription.ethscriptionNumber ?? null,
        }
      })),
      switchMap((items: MarketItem[]) => (group ? this.withItemCollections(items) : this.attributesSvc.addAttributes(slug, items)).pipe(
        catchError(error => {
          console.warn('Could not load traits for refreshed market data', { slug, error });
          return of(items);
        }),
      )),
      catchError(error => {
        console.warn('Could not refresh market data', { slug, error });
        return EMPTY;
      }),
    );

    // REST catches up a visible grid if Realtime misses a listing or the tab was suspended.
    const visibleRefresh$ = this.store.select(selectMarketType).pipe(
      switchMap(type => type === 'listings' ? merge(timer(60_000, 60_000), this.browserResume$).pipe(
        filter(() => !document.hidden),
      ) : EMPTY),
    );
    return merge(this.watchEthscriptionsBySlug(slug), this.watchBidsAndListings(), visibleRefresh$).pipe(
      startWith(undefined),
      switchMap(() => rpcFetch$),
      distinctUntilChanged((before, after) => JSON.stringify(before) === JSON.stringify(after)),
    );
  }

  /**
   * Watches for changes to ethscriptions by slug
   * @param slug Collection slug
   */
  private watchEthscriptionsBySlug(slug: string): Observable<void> {
    if (isGroupSlug(slug)) return this.watchGroup(slug);
    return this.ethscriptionRowChanges(slug).pipe(
      debounceTime(3000),
      map(() => undefined),
    );
  }

  /**
   * Each change to an ethscription in a collection, as its new row (for a deletion, what's known of
   * the old one). One realtime channel per collection, shared.
   */
  private ethscriptionChannels = new Map<string, Observable<any>>();
  private ethscriptionRowChanges(slug: string): Observable<any> {
    if (!this.ethscriptionChannels.has(slug)) {
      const channel$ = new Observable<any>((subscriber) => {
        const channel = this.openChannel(`ethscriptions_changes__${slug}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'ethscriptions' + this.suffix,
              filter: `slug=eq.${slug}`
            },
            (payload: any) => {
              const row = payload.new && Object.keys(payload.new).length ? payload.new : payload.old;
              subscriber.next(row ?? {});
            }
          )
          .subscribe();

        return () => {
          channel.unsubscribe();
          this.ethscriptionChannels.delete(slug);
        };
      }).pipe(
        share()
      );
      this.ethscriptionChannels.set(slug, channel$);
    }
    return this.ethscriptionChannels.get(slug)!;
  }

  ////////////////////////////////////////////////////////
  // EVENTS //////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches events with optional filters
   * @param limit Number of events to fetch
   * @param type Event type filter
   * @param slug Collection slug filter
   */
  fetchEvents(
    offset: number,
    limit: number,
    types: EventType[],
    slug: string,
  ): Observable<Event[]> {
    // Several kinds of event: one comma-separated list
    const p_type = types.length ? types.join(',') : null;
    const rpcFetch$ = defer(() => from(
      isGroupSlug(slug)
        ? supabase.rpc('fetch_group_events', { p_limit: limit, p_type, p_group: slug, p_offset: offset })
        : supabase.rpc(
          'fetch_events' + this.suffix,
          {
            p_limit: limit,
            p_type,
            p_collection_slug: slug,
            p_offset: offset,
          }
        )
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;

        const result = (res.data || []).map((tx: any) => {
          let type = this.normalizeEventType(tx.type);
          if (type === 'transfer') {
            if (tx.to?.toLowerCase() === environment.bridgeAddress) type = 'bridgeOut';
            if (tx.from?.toLowerCase() === environment.bridgeAddress) type = 'bridgeIn';
          }
          // A collection group's events carry the item's ethscription number
          const { ethscriptionNumber, ...rest } = tx;
          return { ...rest, type, groupNumber: ethscriptionNumber ?? null } as Event;
        });
        return result;
      }),
      switchMap((events: Event[]) => from(this.addWrapTokens(events))),
      // Sales without transfers: a bundle sale's other items are only in the vault's transfers
      switchMap((events: Event[]) => types.includes('HashBought') && !types.includes('transfer')
        ? from(this.addBundleItems(events))
        : of(events)),
      retry({
        count: 2,
        delay: (_err, retryCount) => timer(retryCount * 500),
      }),
      catchError((err) => {
        console.warn('Failed to fetch recent activity events', { slug, types, offset, err });
        return of([]);
      }),
    );

    return merge(
      rpcFetch$,
      merge(
        // An item changing hands (sales, deposits, withdrawals, settlements)
        this.watchEthscriptionsBySlug(slug),
        // Activity that leaves the owner as it is: bids, and listing an escrowed item again
        this.watchBidsAndListings(),
      ).pipe(
        switchMap(() => rpcFetch$)
      )
    );
  }

  /** Columns for telling which items were in a vault together at a given block */
  private static readonly WRAP_STAY_COLUMNS = 'hashId, wrapperContract, wrapperTokenId, wrappedAtBlock, unwrappedAtBlock';

  /** A wrap row's vault ("contract:tokenId") */
  private static wrapToken(row: any): string {
    return `${row.wrapperContract}:${row.wrapperTokenId}`;
  }

  /**
   * Whether a wrap row's item was in its vault at `block`. Items share a vault over time (a vault
   * can be emptied and reused, or an item rewrapped), so only a stay covering the event counts.
   * An unknown block or date counts as covering it.
   */
  private static inVaultAt(row: any, block: number | string | null | undefined): boolean {
    if (block === null || block === undefined) return true;
    const at = Number(block);
    const from = row.wrappedAtBlock === null || row.wrappedAtBlock === undefined ? null : Number(row.wrappedAtBlock);
    const to = row.unwrappedAtBlock === null || row.unwrappedAtBlock === undefined ? null : Number(row.unwrappedAtBlock);
    return (from === null || from <= at) && (to === null || at <= to);
  }

  /** Block numbers of Recent Activity events (which don't carry them), by txId */
  private async eventBlocks(txIds: string[]): Promise<Map<string, number | null>> {
    const blocks = new Map<string, number | null>();
    if (!txIds.length) return blocks;
    const { data, error } = await supabase
      .from('events' + this.suffix)
      .select('txId, blockNumber')
      .in('txId', txIds);
    if (error) throw error;
    for (const row of data ?? []) blocks.set(row.txId, row.blockNumber ?? null);
    return blocks;
  }

  /**
   * Notes which vaults each item was in at the time, on events that share their transaction (or
   * OpenSea listing) with others, so Recent Activity can show a bundle's events together. If the
   * lookup fails, the events show one by one.
   */
  private async addWrapTokens(events: Event[]): Promise<Event[]> {
    const perTx = new Map<string, number>();
    for (const event of events) if (event.txHash) perTx.set(event.txHash, (perTx.get(event.txHash) ?? 0) + 1);
    const shared = events.filter((event) => (perTx.get(event.txHash) ?? 0) > 1);
    const hashIds = [...new Set(shared.map((event) => event.hashId))];
    if (!hashIds.length) return events;

    try {
      const { data, error } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('hashId', hashIds);
      if (error) throw error;
      if (!data?.length) return events;
      const blocks = await this.eventBlocks([...new Set(shared.map((event) => event.txId))]);

      return events.map((event) => {
        if ((perTx.get(event.txHash) ?? 0) < 2) return event;
        const block = blocks.get(event.txId);
        const wrapTokens = data
          .filter((row: any) => row.hashId === event.hashId && DataService.inVaultAt(row, block))
          .map((row: any) => DataService.wrapToken(row));
        return wrapTokens.length ? { ...event, wrapTokens } : event;
      });
    } catch (error) {
      console.warn('Failed to look up bundles in recent activity', error);
      return events;
    }
  }


  /**
   * For the Sold feed: adds each bundle sale's other items. A bundle (several items in one Emblem
   * vault) is sold as one, and the sale is recorded on one of its items; the others only have the
   * vault transfer in the same transaction, which this feed doesn't load. If the lookup fails, the
   * sales show their recorded item only.
   */
  private async addBundleItems(events: Event[]): Promise<Event[]> {
    const sales = events.filter((event) => event.type === 'HashBought' && event.txHash);
    if (!sales.length) return events;
    try {
      const { data: saleWraps, error: wrapsError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('hashId', [...new Set(sales.map((sale) => sale.hashId))]);
      if (wrapsError) throw wrapsError;
      if (!saleWraps?.length) return events;

      const blocks = await this.eventBlocks(sales.map((sale) => sale.txId));
      // The vaults each sold item was in at its sale
      const saleTokens = new Map<string, Set<string>>();
      for (const sale of sales) {
        const tokens = saleWraps
          .filter((row: any) => row.hashId === sale.hashId && DataService.inVaultAt(row, blocks.get(sale.txId)))
          .map((row: any) => DataService.wrapToken(row));
        if (tokens.length) saleTokens.set(sale.txId, new Set(tokens));
      }
      if (!saleTokens.size) return events;

      const tokenIds = [...new Set(saleWraps.map((row: any) => row.wrapperTokenId))];
      const { data: vaultRows, error: matesError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('wrapperTokenId', tokenIds);
      if (matesError) throw matesError;

      // Each sale's vault-mates at the time of the sale
      const matesBySale = new Map<string, Set<string>>();
      for (const sale of sales) {
        const tokens = saleTokens.get(sale.txId);
        if (!tokens) continue;
        const mates = new Set<string>((vaultRows ?? [])
          .filter((row: any) => row.hashId !== sale.hashId && tokens.has(DataService.wrapToken(row)) && DataService.inVaultAt(row, blocks.get(sale.txId)))
          .map((row: any) => row.hashId));
        if (mates.size) matesBySale.set(sale.txId, mates);
      }
      if (!matesBySale.size) return events;

      const { data: moved, error: movedError } = await supabase
        .from('events' + this.suffix)
        .select(`hashId, txHash, ethscriptions${this.suffix}(tokenId, sha)`)
        .in('txHash', [...new Set(sales.filter((sale) => matesBySale.has(sale.txId)).map((sale) => sale.txHash))])
        .in('hashId', [...new Set([...matesBySale.values()].flatMap((mates) => [...mates]))])
        .eq('type', 'transfer');
      if (movedError) throw movedError;

      return events.map((event) => {
        const mates = matesBySale.get(event.txId);
        if (event.type !== 'HashBought' || !mates) return event;
        const bundleItems = (moved ?? [])
          .filter((row: any) => row.txHash === event.txHash && mates.has(row.hashId))
          .filter((row: any, i: number, all: any[]) => all.findIndex((other) => other.hashId === row.hashId) === i)
          .map((row: any) => {
            const item = row[`ethscriptions${this.suffix}`] ?? {};
            return { hashId: row.hashId, tokenId: item.tokenId ?? null, sha: item.sha };
          })
          .filter((item: { sha?: string }) => !!item.sha);
        return bundleItems.length ? { ...event, bundleItems } : event;
      });
    } catch (error) {
      console.warn('Failed to look up bundle sales in recent activity', error);
      return events;
    }
  }


  /**
   * Fires (at most every 3 seconds) when an auction bid is recorded or a listing changes. Neither
   * changes the item's owner, so watchEthscriptionsBySlug doesn't see them.
   */
  private watchBidsAndListings(): Observable<void> {
    return this.marketRowChanges$.pipe(auditTime(3000), map(() => undefined));
  }

  // Keep each listing's hash available for wallet and item subscribers before coalescing changes.
  private readonly marketRowChanges$ = new Observable<MarketRowChange>(subscriber => {
    const channel = this.openChannel('bids_and_listings')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'auctionBids' + this.suffix }, () => subscriber.next({ kind: 'bid' }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'bids' + this.suffix }, () => subscriber.next({ kind: 'bid' }))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'listings' + this.suffix }, payload => {
        // Deletes carry the primary key on the old row.
        const row = payload.eventType === 'DELETE' ? payload.old : payload.new;
        if (typeof row['hashId'] === 'string') subscriber.next({ kind: 'listing', hashId: row['hashId'].toLowerCase() });
      })
      .subscribe(status => {
        if (status === 'SUBSCRIBED') subscriber.next({ kind: 'subscribed' });
      });
    return () => { void supabase.removeChannel(channel); };
  }).pipe(share());

  /**
   * Fetches events for a single token
   * @param hashId Token hash ID
   */
  fetchSingleTokenEvents(hashId: string): Observable<(Event & { [key: string]: string })[]> {
    const response = supabase
      .from('events' + this.suffix)
      .select(`
        *,
        ethscriptions${this.suffix}(tokenId,slug)
      `)
      .eq('hashId', hashId)
      .order('blockTimestamp', { ascending: false })
      .order('txIndex', { ascending: false });

    return from(response).pipe(
      switchMap((res: any) => {
        if (!res.data.length) return this.fetchUnsupportedTokenEvents(hashId);
        return from(this.addBundleSales(hashId, res.data)).pipe(
          map((events) => {
            // Newest first; within a transaction, the transfer a sale caused above the sale, so it
            // reads as bought, then transferred (like Recent Activity)
            const order = (tx: any) => [new Date(tx.blockTimestamp).getTime(), Number(tx.txIndex ?? -1), tx.type === 'HashBought' ? 1 : 0];
            return [...events].sort((a: any, b: any) => {
              const [ta, ia, sa] = order(a);
              const [tb, ib, sb] = order(b);
              return tb - ta || ib - ia || sa - sb || String(a.txId).localeCompare(String(b.txId));
            });
          }),
        );
      }),
      map((data: any) => {
        return data.map((tx: any) => {
          let type: EventType = this.normalizeEventType(tx.type);

          if (tx.type === 'transfer') {
            if (tx.to.toLowerCase() === environment.marketAddress) type = 'escrow';
            if (tx.to.toLowerCase() === environment.bridgeAddress) type = 'bridgeOut';
            if (tx.from.toLowerCase() === environment.bridgeAddress) type = 'bridgeIn';
          }

          return {
            ...tx,
            ...tx[`ethscriptions${this.suffix}`],
            type,
          };
        }) as (Event & { [key: string]: string })[];
      }),
    );
  }

  /**
   * Marks sales of a bundle (several items in one Emblem vault) this item was in. A bundle sale is
   * recorded once, on one of its items, so the others get a copy of it here, beside their vault
   * transfer. Only items in the same vault at the time of the sale count. If the lookup fails, the
   * history shows as recorded.
   */
  private async addBundleSales(hashId: string, events: any[]): Promise<any[]> {
    try {
      const { data: ownWraps, error: wrapsError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .eq('hashId', hashId);
      if (wrapsError) throw wrapsError;
      if (!ownWraps?.length) return events;

      const { data: vaultRows, error: matesError } = await supabase
        .from('wrapped_ethscriptions' + this.suffix)
        .select(DataService.WRAP_STAY_COLUMNS)
        .in('wrapperTokenId', [...new Set(ownWraps.map((row: any) => row.wrapperTokenId))])
        .neq('hashId', hashId);
      if (matesError) throw matesError;

      // This item's vault-mates at each of its transactions
      const onChain = events.filter((tx) => tx.blockNumber != null);
      const matesByTx = new Map<string, Set<string>>();
      for (const tx of onChain) {
        const tokens = new Set(ownWraps.filter((row: any) => DataService.inVaultAt(row, tx.blockNumber)).map((row: any) => DataService.wrapToken(row)));
        if (!tokens.size) continue;
        const mates = new Set<string>((vaultRows ?? [])
          .filter((row: any) => tokens.has(DataService.wrapToken(row)) && DataService.inVaultAt(row, tx.blockNumber))
          .map((row: any) => row.hashId));
        if (mates.size) matesByTx.set(tx.txHash, new Set([...(matesByTx.get(tx.txHash) ?? []), ...mates]));
      }
      if (!matesByTx.size) return events;

      const { data: mateEvents, error } = await supabase
        .from('events' + this.suffix)
        .select('*')
        .in('txHash', [...matesByTx.keys()])
        .in('hashId', [...new Set([...matesByTx.values()].flatMap((mates) => [...mates]))]);
      if (error) throw error;
      const together = (mateEvents ?? []).filter((tx: any) => matesByTx.get(tx.txHash)?.has(tx.hashId));
      if (!together.length) return events;

      const bundleTxs = new Set(together.map((tx: any) => tx.txHash));
      const ownSales = new Set(events.filter((tx) => tx.type === 'HashBought').map((tx) => tx.txHash));
      const details = events[0][`ethscriptions${this.suffix}`];
      const copies = together
        .filter((tx: any) => tx.type === 'HashBought' && !ownSales.has(tx.txHash))
        .filter((tx: any, i: number, all: any[]) => all.findIndex((other) => other.txHash === tx.txHash) === i)
        .map((tx: any) => ({ ...tx, hashId, txId: `${tx.txId}-bundle`, bundle: true, [`ethscriptions${this.suffix}`]: details }));

      return [
        ...events.map((tx) => tx.type === 'HashBought' && bundleTxs.has(tx.txHash) ? { ...tx, bundle: true } : tx),
        ...copies,
      ];
    } catch (error) {
      console.warn('Failed to look up bundle sales', { hashId, error });
      return events;
    }
  }


  /**
   * Fetches events for an unsupported token from Ethscriptions API
   * @param hashId Token hash ID
   */
  fetchUnsupportedTokenEvents(hashId: string): Observable<(Event & { [key: string]: string })[]> {
    const prefix = this.suffix.replace('_', '');

    // api-v2.ethscriptions.com
    // sepolia-api.ethscriptions.com
    return this.http.get<any>(`https://${prefix ? (prefix + '-') : ''}api.ethscriptions.com/api/ethscriptions/${hashId}`).pipe(
      map((res) => {

        const { valid_transfers } = res;
        // console.log('fetchUnsupportedTokenEvents', valid_transfers);

        const events = valid_transfers
        .sort((a: any, b: any) => a.timestamp > b.timestamp ? -1 : 1)
        .map((tx: any, i: number) => {
          const e: Event = {
            blockHash: tx.block_hash,
            blockNumber: tx.block_number,
            blockTimestamp: new Date(tx.timestamp).toISOString(),
            from: tx.from,
            to: tx.to,
            hashId,
            sha: tx.sha,
            id: tx.id,
            txHash: tx.transaction_hash,
            txId: tx.transaction_hash + '-' + tx.overall_order_number + '-' + tx.transaction_index,
            txIndex: tx.transaction_index,
            type: i === valid_transfers.length - 1 ? 'created' : 'transfer',
            venue: 'native-ethscriptions',
            value: tx.sale_price,
          };
          return { ...e, ...tx } as (Event & { [key: string]: string });
        });

        return events;
      }),
    );
  }

  normalizeEventType(type: EventType | string | null): EventType {
    const normalizedType = type?.toLowerCase();
    if (['itembought', 'sale'].includes(normalizedType || '')) return 'HashBought';
    if (['itemoffered', 'offered', 'itemlisted', 'listed'].includes(normalizedType || '')) return 'HashOffered';
    return type as EventType;
  }

  /**
   * A page of a wallet's activity (the Owned pages' Activity), newest first: everything it did, or
   * had done to it. Or without a wallet, a collection's (the For Sale and All pages').
   * @param slug A collection or collection group; empty is every active collection
   * @param kinds Only these; empty is everything
   */
  fetchMarketActivity(address: string, slug: string, kinds: WalletEventKind[], offset: number, limit: number): Observable<WalletEvent[]> {
    const isGroup = isGroupSlug(slug);
    return defer(() => from(supabase.rpc((address ? 'fetch_wallet_activity' : 'fetch_collection_activity') + this.suffix, {
      ...(address ? { p_wallet: address.toLowerCase() } : {}),
      p_kinds: kinds.length ? kinds.join(',') : null,
      p_slug: isGroup ? null : slug || null,
      ...(isGroup ? { p_group: slug } : {}),
      p_limit: limit,
      p_offset: offset,
    }))).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return (res.data ?? []).map(({ ethscriptionNumber, wrapTokens, ...event }: any) => {
          let type = this.normalizeEventType(event.type);
          if (type === 'transfer') {
            if (event.to?.toLowerCase() === environment.bridgeAddress) type = 'bridgeOut';
            if (event.from?.toLowerCase() === environment.bridgeAddress) type = 'bridgeIn';
          }
          return { ...event, type, groupNumber: ethscriptionNumber ?? null, wrapTokens: wrapTokens ?? undefined } as WalletEvent;
        });
      }),
      // Sales without transfers: a bundle sale's other items are only in the vault's transfers
      switchMap((events: WalletEvent[]) => kinds.length && !kinds.includes('sent') && !kinds.includes('received') && !kinds.includes('transfer')
        ? from(this.addBundleItems(events) as Promise<WalletEvent[]>)
        : of(events)),
      retry({ count: 2, delay: (_err, retryCount) => timer(retryCount * 500) }),
    );
  }

  /**
   * Fires (at most every 3 seconds) when a wallet (or without one, a collection) may have new activity:
   * an item of its changes, or a listing or auction bid does
   * @param slug As fetchMarketActivity's
   */
  watchMarketActivity(address: string, slug: string): Observable<void> {
    address = address.toLowerCase();
    const slugs$ = !slug
      ? this.store.select(dataStateSelectors.selectCollections).pipe(
        filter((collections) => collections.length > 0),
        take(1),
        map((collections) => collections.filter((collection) => !collection.group).map((collection) => collection.slug)),
      )
      : isGroupSlug(slug) ? this.groupMembers(slug) : of([slug]);
    return merge(
      slugs$.pipe(
        switchMap((slugs) => merge(...slugs.map((each) => this.ethscriptionRowChanges(each)))),
        filter((row) => !address || row?.owner?.toLowerCase() === address || row?.prevOwner?.toLowerCase() === address),
      ),
      this.watchBidsAndListings(),
    ).pipe(
      debounceTime(3000),
      map(() => undefined),
    );
  }

  ////////////////////////////////////////////////////////
  // TOP SALES ///////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /** A collection's biggest sales, biggest first, for the Top Sales row on its page */
  fetchTopSales(slug: string, limit: number): Observable<TopSale[]> {
    const request = isGroupSlug(slug)
      ? supabase.rpc('fetch_group_top_sales', { p_group: slug, p_limit: limit })
      : supabase.rpc(`fetch_top_sales${this.suffix}`, { p_slug: slug, p_limit: limit });
    return from(request).pipe(
      map((res: any) => (res.error ? [] : (res.data ?? [])).map((sale: any) => ({
        hashId: sale.hashId,
        tokenId: Number(sale.tokenId),
        sha: sale.sha,
        slug: sale.slug ?? slug,
        groupNumber: sale.ethscriptionNumber ?? null,
        value: Number(sale.value),
        blockTimestamp: sale.blockTimestamp,
        txHash: sale.txHash,
      }))),
      catchError(() => of([])),
    );
  }

  ////////////////////////////////////////////////////////
  // HOME ////////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /** Everything the home page shows (fetch_home), or null if it couldn't be fetched */
  fetchHome(): Observable<HomeData | null> {
    return defer(() => from(supabase.rpc(`fetch_home${this.suffix}`))).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return res.data as HomeData;
      }),
      retry({ count: 2, delay: (_err, retryCount) => timer(retryCount * 500) }),
      catchError((err) => {
        console.warn('Failed to fetch the home page', err);
        return of(null);
      }),
    );
  }

  /** The newest pictures and texts inscribed outside the collections (mainnet only; none if the relay doesn't answer) */
  fetchOutsideInscriptions(): Observable<OutsideInscription[]> {
    if (environment.chainId !== 1) return of([]);
    return this.http.get<OutsideInscription[]>(`${environment.relayUrl}/inscriptions/recent`).pipe(
      map((list) => Array.isArray(list) ? list : []),
      catchError((err) => {
        console.warn('Failed to fetch the newest inscriptions outside the collections', err);
        return of([]);
      }),
    );
  }

  /** The home page's Live tab: the latest 50 of the kinds picked (none: all), across the collections */
  fetchHomeActivity(kinds: HomeActivityKind[]): Observable<HomeSale[] | null> {
    return defer(() => from(supabase.rpc(`fetch_home_activity${this.suffix}`, { p_kinds: kinds.length ? kinds.join(',') : null }))).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return (res.data ?? []) as HomeSale[];
      }),
      retry({ count: 2, delay: (_err, retryCount) => timer(retryCount * 500) }),
      catchError((err) => {
        console.warn('Failed to fetch the home page activity', err);
        return of(null);
      }),
    );
  }

  ////////////////////////////////////////////////////////
  // MARKET ITEMS ////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Gets hash ID from token ID
   * @param tokenId Token ID
   */
  /** Each wallet's profile lookup (lowercase address), so revisits don't ask again */
  private profiles = new Map<string, Promise<WalletProfile | null>>();
  /** Profiles saved here (profile editor), until api.ethscriptions.com has them */
  private savedProfiles = new Map<string, { hashId: string; profile: WalletProfile | null; at: number }>();
  /** A wallet (lowercase address) whose profile was just saved: pages showing it fetch it again */
  profileSaved$ = new Subject<string>();

  /**
   * A profile just inscribed (its JSON, in transaction `hashId`): every page shows it now, before
   * api.ethscriptions.com has it
   */
  setSavedProfile(address: string, hashId: string, json: Record<string, unknown>): void {
    const key = address.toLowerCase();
    const profile = parseProfileJson(json, hashId);
    this.savedProfiles.set(key, { hashId: hashId.toLowerCase(), profile, at: Date.now() });
    this.profiles.set(key, Promise.resolve(profile));
    this.profileSaved$.next(key);
  }

  /**
   * Whether an ethscription with exactly this content (a data: URI) exists already; null if neither
   * api.ethscriptions.com nor Floored's copy of it could say
   */
  async contentExists(dataUri: string): Promise<boolean | null> {
    const found = await this.lookupContent(dataUri, [ETHSCRIPTIONS_API, FLOORED_ETHSCRIPTIONS_API]);
    return found === null ? null : !!found;
  }

  /**
   * A wallet's ethscriptions.com profile: the newest profile it inscribed to the zero address, from
   * api.ethscriptions.com (mainnet only). Null if it has none, or the API didn't answer.
   */
  fetchWalletProfile(address: string): Promise<WalletProfile | null> {
    const key = address.toLowerCase();
    if (environment.chainId !== 1 || !/^0x[0-9a-f]{40}$/.test(key)) return Promise.resolve(null);

    let lookup = this.profiles.get(key);
    if (!lookup) {
      const params = new HttpParams()
        .set('creator', key)
        .set('mimetype', 'application/vnd.esc.user.profile+json')
        .set('sort_order', 'desc')
        .set('max_results', '10');
      lookup = firstValueFrom(this.http.get<any>('https://api.ethscriptions.com/v2/ethscriptions', { params }))
        .then(async (res) => {
          const zero = '0x' + '0'.repeat(40);
          const newest = (res?.result ?? []).find((item: any) => item?.initial_owner?.toLowerCase() === zero);
          const profile = newest ? parseWalletProfile(newest) : null;
          // Just saved here: ours until the API has it (it's a block or so behind)
          const saved = this.savedProfiles.get(key);
          if (saved && saved.hashId !== profile?.hashId && Date.now() - saved.at < 30 * 60 * 1000) return saved.profile;
          // A picture pasted in (a data: URI) can still be an ethscription: the same content
          if (profile?.image?.startsWith('data:') && !profile.imageHashId) {
            profile.imageHashId = await this.findEthscriptionByContent(profile.image);
          }
          return profile;
        })
        .catch((error) => {
          console.warn('Failed to fetch the wallet profile', error);
          this.profiles.delete(key);
          return null;
        });
      this.profiles.set(key, lookup);
    }
    return lookup;
  }

  /**
   * The ethscription with exactly this content (a data: URI), by its SHA-256, from
   * api.ethscriptions.com; null if there isn't one, or it can't be checked (hashing needs a secure
   * page: https or localhost)
   */
  private async findEthscriptionByContent(dataUri: string): Promise<string | null> {
    return (await this.lookupContent(dataUri, [ETHSCRIPTIONS_API])) || null;
  }

  /**
   * The ethscription with exactly this content, asking each API in turn until one answers: its hash,
   * false if there's none, null if none of them answered (or the page can't hash: https or localhost)
   */
  private async lookupContent(dataUri: string, apis: string[]): Promise<string | false | null> {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(dataUri));
    const sha = '0x' + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    for (const api of apis) {
      try {
        const res = await firstValueFrom(this.http.get<any>(`${api}/v2/ethscriptions/exists/${sha}`).pipe(timeout(8000)));
        if (res?.result?.exists === false) return false;
        const hashId = res?.result?.exists === true ? res.result.ethscription?.transaction_hash : null;
        if (typeof hashId === 'string' && /^0x[0-9a-f]{64}$/i.test(hashId)) return hashId.toLowerCase();
      } catch {
        // The next API
      }
    }
    return null;
  }

  /**
   * An ethscription's mimetype (image/png …), from api.ethscriptions.com or else Floored's copy of
   * it: false if there's no ethscription with that ID, null if neither answered
   */
  async ethscriptionMimetype(hashId: string): Promise<string | false | null> {
    for (const api of [ETHSCRIPTIONS_API, FLOORED_ETHSCRIPTIONS_API]) {
      try {
        const res = await firstValueFrom(this.http.get<any>(`${api}/v2/ethscriptions/${hashId.toLowerCase()}`).pipe(timeout(8000)));
        const mimetype = res?.result?.mimetype;
        if (typeof mimetype === 'string') return mimetype.toLowerCase();
      } catch (err: any) {
        if (err?.status === 404) return false;
      }
    }
    return null;
  }

  /**
   * Whether a domain exists (has DNS records), from Cloudflare's DNS over HTTPS: false if there's no
   * such domain, null if it couldn't say. For the profile editor's website warning.
   */
  async domainExists(host: string): Promise<boolean | null> {
    try {
      const res = await firstValueFrom(this.http.get<any>('https://cloudflare-dns.com/dns-query', {
        params: { name: host, type: 'A' },
        headers: { accept: 'application/dns-json' },
      }).pipe(timeout(5000)));
      return res?.Status === 0 ? true : res?.Status === 3 ? false : null;
    } catch {
      return null;
    }
  }

  /** An ethscription's hash by its ethscription number, from api.ethscriptions.com (mainnet only) */
  async getHashIdFromEthscriptionNumber(number: string): Promise<string | null> {
    if (environment.chainId !== 1) return null;
    try {
      const res = await firstValueFrom(this.http.get<any>(`https://api.ethscriptions.com/v2/ethscriptions/${number}`));
      const hashId = res?.result?.transaction_hash;
      return typeof hashId === 'string' && /^0x[0-9a-f]{64}$/i.test(hashId) ? hashId.toLowerCase() : null;
    } catch {
      return null;
    }
  }

  async getHashIdFromTokenId(slug: string, tokenId: string): Promise<string | null> {
    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('hashId')
      .eq('slug', slug)
      .eq('tokenId', tokenId);

    const res = await query;
    if (res?.data?.length) return res.data[0]?.hashId;
    return null;
  }

  /**
   * Fetches SHA from hash ID
   * @param hashId Token hash ID
   */
  async fetchShaFromHashId(hashId: string): Promise<string | null> {
    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('sha')
      .eq('hashId', hashId);

    const res = await query;
    if (res?.data?.length) return res.data[0]?.sha;
    return null;
  }

  /**
   * Fetches data for a single market item
   * @param hashId Token hash ID
   */
  fetchSingleMarketItem(hashId: string): Observable<MarketItem> {
    if (!hashId) return of({} as MarketItem);
    hashId = hashId.toLowerCase();

    const formatMarketItemFromResponse = (data: any) => {
      const { [`collections${this.suffix}`]: collection, [`nfts${this.suffix}`]: nfts,
        [`wrapped_ethscriptions${this.suffix}`]: wraps, ...row } = data;
      const nft = nfts?.[0] ? { tokenId: nfts[0].tokenId, owner: nfts[0].owner } : undefined;

      // Wrapped (e.g. in an Emblem vault): only while the item is still at its vault's address
      const wrapRow = (wraps ?? []).find((w: any) =>
        w.active && w.vaultAddress && w.vaultAddress === row.owner
      );
      const wrap: MarketItem['wrap'] = wrapRow
        ? { venue: wrapRow.wrapperVenue, owner: wrapRow.wrappedOwner ?? null, vaultAddress: wrapRow.vaultAddress, tokenId: wrapRow.wrapperTokenId, contract: wrapRow.wrapperContract }
        : null;

      return {
        ...row, collection, collectionName: collection?.name, nft, wrap,
        isEscrowed: row.owner === environment.marketAddress,
        escrowVenue: getExternalEscrow(row.owner)?.venue ?? null,
        isBridged: row.owner === environment.bridgeAddress,
        isAuctioned: row.owner === environment.auctionHouseAddress,
        isSupported: !!collection,
        attributes: [],
      } as MarketItem;
    };

    const fetch$ = defer(() => from(supabase
      .from('ethscriptions' + this.suffix)
      .select(`
        *,
        collections${this.suffix}(singleName,slug,name,supply,hasBackgrounds),
        nfts${this.suffix}(hashId,tokenId,owner),
        wrapped_ethscriptions${this.suffix}(wrapperVenue,wrapperContract,wrapperTokenId,vaultAddress,wrappedOwner,active)
      `)
      .eq('hashId', hashId)
      .limit(1)
    )).pipe(
      switchMap(({ data, error }) => {
        if (error) throw error;
        return data?.[0] ? of(formatMarketItemFromResponse(data[0])) : this.fetchUnsupportedItem(hashId);
      }),
      switchMap((marketItem: MarketItem) => forkJoin([
        this.attributesSvc.addAttributes(marketItem.slug, [marketItem]).pipe(catchError(() => of([marketItem]))),
        marketItem.isEscrowed ? from(this.getListingFromHashId(marketItem.hashId, marketItem.prevOwner)) : of(null),
        this.checkConsensus([marketItem]),
        from(this.getExternalListing(marketItem)),
        from(this.getWrapBundleSize(marketItem.wrap)),
      ])),
      map(([[marketItem], listing, [consensus], externalListing, bundleSize]) => ({
        ...consensus,
        ...marketItem,
        wrap: marketItem.wrap ? { ...marketItem.wrap, bundleSize } : marketItem.wrap,
        // Make sure the listing is from the previous owner and the item is escrowed.
        listing: (listing?.listedBy.toLowerCase() === marketItem.prevOwner?.toLowerCase() && marketItem.owner === environment.marketAddress) ? listing : null,
        externalListing: externalListing ? { ...externalListing, bundleSize } : null,
      })),
      retry({ count: 2, delay: 500 }),
      catchError(error => {
        console.warn('Could not refresh item', { hashId, error });
        return EMPTY;
      }),
    );

    // A local receipt may precede indexing. Keep checking for a short interval after it arrives.
    const ownTransaction$ = this.actions$.pipe(
      ofType(upsertNotification),
      filter(({ notification }) => notification.type === 'complete'
        && (notification.hashId === hashId || !!notification.hashIds?.includes(hashId))),
      switchMap(() => timer(1000, 3000).pipe(take(7))),
    );
    return merge(
      this.watchItemChanges(hashId),
      this.marketRowChanges$.pipe(filter(change => change.kind === 'subscribed'
        || (change.kind === 'listing' && change.hashId === hashId))),
      this.browserResume$,
      ownTransaction$,
    ).pipe(
      auditTime(300),
      startWith(undefined),
      switchMap(() => fetch$.pipe(
        // Wait for the last read before checking consensus again. A slow provider must finish.
        expand(item => item.consensus === true ? EMPTY : timer(1000).pipe(switchMap(() => fetch$))),
      )),
      distinctUntilChanged((prev, curr) =>
        prev.hashId === curr.hashId && prev.consensus === curr.consensus
        && prev.owner === curr.owner && prev.prevOwner === curr.prevOwner
        && prev.listing?.listed === curr.listing?.listed && prev.listing?.minValue === curr.listing?.minValue
        && prev.listing?.listedBy === curr.listing?.listedBy && prev.listing?.toAddress === curr.listing?.toAddress
        && JSON.stringify(prev.wrap) === JSON.stringify(curr.wrap)
        && JSON.stringify(prev.externalListing) === JSON.stringify(curr.externalListing)
      ),
      share(),
    );
  }

  private watchItemChanges(hashId: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const channel = this.openChannel(`item_changes__${hashId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'events' + this.suffix, filter: `hashId=eq.${hashId}` }, () => subscriber.next())
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'ethscriptions' + this.suffix, filter: `hashId=eq.${hashId}` }, () => subscriber.next())
        .subscribe(status => {
          if (status === 'SUBSCRIBED') subscriber.next();
        });

      return () => { void supabase.removeChannel(channel); };
    });
  }

  /**
   * Fetches data for an unsupported item
   * @param hashId Token hash ID
   */
  fetchUnsupportedItem(hashId: string): Observable<MarketItem> {
    const prefix = this.suffix.replace('_', '');

    const baseUrl = `https://ethscriptions-api${prefix ? ('-' + prefix) : ''}.flooredape.io`;

    return this.http.get<any>(`${baseUrl}/ethscriptions/${hashId}`).pipe(
      map((res: any) => {
        const { result } = res;
        const item: MarketItem = {
          slug: '',
          hashId: result.transaction_hash,
          tokenId: result.ethscription_number,
          createdAt: new Date(+result.block_timestamp * 1000).toISOString(),
          owner: result.current_owner,
          prevOwner: result.previous_owner,
          sha: result.content_sha?.replace('0x', ''),
          loading: false,

          imageUri: result.attachment_path ? `${baseUrl}${result.attachment_path}` : result.content_uri,
          creator: result.creator,
          externalHistory: externalHistory(result),

          collection: {
            singleName: 'Ethscription',
            name: 'Ethscriptions',
          },
        };

        // Held in escrow (ours or another market's), bridged or auctioned, as for our own items
        item.isSupported = false;
        item.isEscrowed = item.owner === environment.marketAddress;
        item.escrowVenue = getExternalEscrow(item.owner)?.venue ?? null;
        item.isBridged = item.owner === environment.bridgeAddress;
        item.isAuctioned = item.owner === environment.auctionHouseAddress;

        return item;
      }),
      catchError((err) => {
        return of({
          slug: '',
          hashId,
          tokenId: -1,
          createdAt: new Date().toISOString(),
          owner: '',
          prevOwner: '',
          sha: '',
          loading: false,
          collection: {
            singleName: 'Ethscription',
            name: 'Ethscriptions',
          }
        } as MarketItem);
      }),
    );
  }

  /**
   * Gets listing data for a token
   * @param hashId Token hash ID
   */
  /**
   * Which of `addresses` (lowercase) are wrapper vaults, e.g. Emblem's: each wrapped item has its
   * own vault address. Returns address → the wrapper's venue.
   */
  async fetchVaultVenues(addresses: string[]): Promise<Map<string, EventVenue>> {
    const venues = new Map<string, EventVenue>();
    if (!addresses.length) return venues;
    const { data, error } = await supabase
      .from('wrapped_ethscriptions' + this.suffix)
      .select('vaultAddress, wrapperVenue')
      .in('vaultAddress', addresses);
    if (error) throw error;
    for (const row of data ?? []) venues.set(row.vaultAddress, row.wrapperVenue as EventVenue);
    return venues;
  }

  async transferVaultMembers(vault: VaultSelection, owner: string): Promise<VaultMember[]> {
    const signal = AbortSignal.timeout(10000);
    const [metadata, result] = await Promise.all([
      fetch('https://v2.emblemvault.io/meta/' + encodeURIComponent(vault.tokenId), {
        signal, cache: 'no-store', referrerPolicy: 'no-referrer',
      }).then(response => {
        if (!response.ok) throw new Error('Vault metadata unavailable');
        return response.json();
      }),
      supabase.from('wrapped_ethscriptions' + this.suffix)
        .select(`wrappedOwner,vaultAddress,item:ethscriptions${this.suffix}(owner,hashId,sha,slug,tokenId)`, { count: 'exact' })
        .eq('active', true).eq('wrapperContract', vault.contract).eq('wrapperTokenId', vault.tokenId)
        .abortSignal(signal),
    ]);
    if (result.error) throw result.error;
    const members = result.data.map((row: any) => {
      if (row.wrappedOwner !== owner || !row.vaultAddress || row.item?.owner !== row.vaultAddress) {
        throw new Error('Vault ownership changed');
      }
      return row.item;
    });
    return verifyVault(vault, owner, metadata, members, result.count);
  }

  async getOpenSeaListingRows(hashIds: string[]): Promise<OpenSeaListingRow[]> {
    if (environment.chainId !== 1) return [];
    const rows: OpenSeaListingRow[] = [];
    for (let offset = 0; offset < hashIds.length; offset += CONSENSUS_BATCH_SIZE) {
      const { data, error } = await supabase.from('ethscriptions').select(`
        hashId, owner,
        wrapped_ethscriptions!inner(wrapperContract, wrapperTokenId, vaultAddress, wrappedOwner),
        listings!inner(minValue, listedBy)
      `).in('hashId', hashIds.slice(offset, offset + CONSENSUS_BATCH_SIZE))
        .eq('wrapped_ethscriptions.active', true)
        .eq('listings.venue', 'opensea')
        .eq('listings.toAddress', '0x0000000000000000000000000000000000000000')
        .abortSignal(AbortSignal.timeout(10000));
      if (error) throw new Error('Could not verify the OpenSea listings. Try again.');
      rows.push(...data);
    }
    return rows;
  }

  /** How many items the wrapper token holding this item has right now (a vault can hold several) */
  async getWrapBundleSize(wrap: MarketItem['wrap']): Promise<number | undefined> {
    if (!wrap?.tokenId || !wrap.contract) return undefined;
    const { data, error } = await supabase.rpc('wrapped_bundle_size' + this.suffix, {
      p_wrapper_contract: wrap.contract,
      p_wrapper_token_id: wrap.tokenId,
    });
    if (error) throw error;
    return Number(data) || undefined;
  }

  /**
   * The item's public listing at another market (if any): by the depositor, at the market holding
   * it in escrow, or for a wrapped item, by the wrapper's holder on OpenSea.
   */
  async getExternalListing(item: MarketItem): Promise<ExternalListing | null> {
    const venue = item.escrowVenue ?? (item.wrap?.owner ? 'opensea' : null);
    const seller = item.escrowVenue ? item.prevOwner : item.wrap?.owner;
    if (!venue || !seller) return null;
    const { data, error } = await supabase
      .from('listings' + this.suffix)
      .select('venue, createdAt, minValue, listedBy, txHash')
      .eq('hashId', item.hashId)
      .eq('venue', venue)
      .eq('listedBy', seller.toLowerCase())
      .eq('toAddress', '0x0000000000000000000000000000000000000000')
      .limit(1);
    if (error) throw error;
    return (data?.[0] as ExternalListing) ?? null;
  }

  async getListingFromHashId(hashId: string | undefined, prevOwner: string | null | undefined): Promise<Listing | null> {
    if (!hashId || !prevOwner) return null;

    try {
      const [
        callL1,
        // callL2,
      ] = await Promise.all([
        this.web3Svc.readMarketContract('hashesOfferedForSale', [prevOwner, hashId]),
        // this.web3Svc.phunksOfferedForSaleL2(hashId),
      ]);

      const offer = callL1[0] ? callL1 : null;
      if (!offer?.[0]) return null;

      const listing = {
        createdAt: new Date().toISOString(),
        hashId: offer[1],
        minValue: offer[3].toString(),
        listedBy: offer[2],
        toAddress: offer[4],
        listed: offer[0],
      };

      return listing;
    } catch (error) {
      return null;
    }
  }

  /**
   * Checks consensus status for market items
   * @param marketItems Array of market items to check
   */
  async checkConsensus(marketItems: MarketItem[]): Promise<MarketItem[]> {
    if (!marketItems.length) return [];

    // Ethscriptions no longer runs a Sepolia indexer, so there's nothing to check against there.
    // Testnet only: mainnet always checks.
    if (environment.chainId === 11155111) {
      return marketItems.map((marketItem: MarketItem) => ({ ...marketItem, consensus: true }));
    }

    const checkedItems: MarketItem[] = [];
    // Keep each request below the API's 100-result page size and keep GET URLs short.
    for (let offset = 0; offset < marketItems.length; offset += CONSENSUS_BATCH_SIZE) {
      const batch = marketItems.slice(offset, offset + CONSENSUS_BATCH_SIZE);
      const params = new HttpParams({ fromObject: {
        max_results: CONSENSUS_BATCH_SIZE,
        'transaction_hash[]': batch.map(item => item.hashId),
      } });
      const fetchPage = (pageKey?: string) => this.http.get<ConsensusApiPage>(
        `${ETHSCRIPTIONS_API}/v2/ethscriptions`,
        { params: pageKey ? params.set('page_key', pageKey) : params },
      );

      try {
        const apiResults = await firstValueFrom(fetchPage().pipe(
          expand(page => page.pagination?.has_more ? fetchPage(page.pagination.page_key) : EMPTY),
          reduce((items: ConsensusApiItem[], page) => items.concat(page.result ?? []), []),
        ));
        const resultsByHash = new Map(apiResults.map(item => [item.transaction_hash?.toLowerCase(), item]));

        const checkedBatch = batch.map(item => {
          const apiItem = resultsByHash.get(item.hashId.toLowerCase());
          if (!apiItem) {
            return { ...item, consensus: false };
          }

          const consensus = item.owner?.toLowerCase() === apiItem.current_owner?.toLowerCase()
            && (!item.prevOwner || item.prevOwner.toLowerCase() === apiItem.previous_owner?.toLowerCase());
          const ethscriptionNumber = apiItem.ethscription_number?.toString() ?? null;
          return { ...item, consensus, ethscriptionNumber };
        });
        checkedItems.push(...checkedBatch);
      } catch (err) {
        console.log('checkConsensus error', err);
        checkedItems.push(...batch.map(item => ({ ...item, consensus: false })));
      }
    }
    return checkedItems;
  }

  ////////////////////////////////////////////////////////
  // CHECKS //////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Checks if addresses are holders
   * @param addresses Array of addresses to check
   */
  addressesAreHolders(addresses: string[]): Observable<any> {
    if (!addresses.length) return of([]);

    const query = supabase
      .rpc('addresses_are_holders' + this.suffix, { addresses });

    return from(query).pipe(
      map((res: any) => res.data),
    );
  }

  /**
   * Checks if an address is banned
   * @param address Address to check
   */
  async checkIsBanned(address: string): Promise<boolean> {
    if (environment.chainId === 1) return false;
    if (!address) return false;

    const { data, error } = await supabase
      .from('buyBans' + this.suffix)
      .select('*')
      .eq('id', address.toLowerCase());

    if (!data) return false;
    return data?.length > 0;
  }

  ////////////////////////////////////////////////////////
  // COLLECTIONS /////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches collections with preview data
   * @param previewLimit Number of preview items per collection
   */
  fetchCollections(onlyDisabled = false): Observable<Collection[]> {
    let params: any = {
      preview_limit: 20,
      show_inactive: onlyDisabled,
    };

    // Initial fetch
    const rpcFetch$: Observable<Collection[]> = defer(() => from(
      supabase.rpc(
        'fetch_collections_with_previews' + this.suffix,
        params
      )
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        if (!res.data) return [];
        return res.data
          .map((item: any) => ({
            ...item.ethscription,
            previews: item.ethscription?.previews || [],
          }))
          .sort((a: Collection, b: Collection) => a.id - b.id)
          .filter((item: Collection) => {
            if (environment.standalone) {
              return item.slug === environment.defaultCollection;
            }
            return true;
          });
      }),
      retry({
        count: 2,
        delay: (_err, retryCount) => timer(retryCount * 500),
      }),
      catchError((err) => {
        console.warn('Failed to fetch collections', { onlyDisabled, err });
        return of([]);
      }),
      // tap((res) => console.log('fetchCollections', res)),
    );

    // Realtime changes
    const changes$ = new Observable<Collection[]>(subscriber => {
      const channel = this.openChannel('collections_changes')
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'collections' + this.suffix
          },
          (payload) => {
            subscriber.next(payload.new as Collection[]);
          }
        )
        .subscribe();

      return () => {
        channel.unsubscribe();
      };
    }).pipe(switchMap(() => rpcFetch$));

    return merge(rpcFetch$, changes$);
  }

  /**
   * Fetches disabled collections
   */
  fetchDisabledCollections(): Observable<any[]> {
    return this.fetchCollections(true);
  }

  /**
   * Fetches stats for a collection
   * @param slug Collection slug
   * @param days Number of days to fetch stats for
   */
  /** A collection's volume (all time, 30 days, 7 days, 24 hours), sales and owners, for its stats bar */
  fetchCollectionStats(slug: string): Observable<CollectionStats | null> {
    const request = isGroupSlug(slug)
      ? supabase.rpc('fetch_group_stats', { p_group: slug })
      : supabase.rpc(`fetch_collection_stats${this.suffix}`, { p_slug: slug });
    return from(request).pipe(
      map((res: any) => {
        if (res.error || !res.data) return null;
        const data = res.data;
        return {
          volume: Number(data.volume),
          volume7d: Number(data.volume7d),
          volume30d: Number(data.volume30d),
          volume24h: Number(data.volume24h),
          sales: Number(data.sales),
          owners: Number(data.owners),
        };
      }),
      catchError(() => of(null)),
    );
  }

  /**
   * Fetches paginated data with filters
   * @param slug Collection slug
   * @param fromNum Starting number
   * @param toNum Ending number
   * @param filters Optional filters
   */
  fetchAllWithPagination(
    slug: string,
    fromNum: number,
    toNum: number,
    filters?: any,
    sortBy?: SortOption,
  ): Observable<MarketState['activeMarketRouteData']> {

    const group = isGroupSlug(slug);

    // A failed request (e.g. a statement timeout while the database is cold) is tried twice more.
    // A collection group's has no trait filters, and sorts by ethscription number unless told otherwise.
    return defer(() => from(
      group
        ? supabase.rpc('fetch_group_all_with_pagination', {
          p_group: slug,
          p_from_num: fromNum,
          p_to_num: toNum,
          p_sort_by: sortBy,
        })
        : supabase.rpc(`fetch_all_with_pagination${this.suffix}`, {
          p_slug: slug,
          p_from_num: fromNum,
          p_to_num: toNum,
          p_filters: filters,
          p_sort_by: sortBy,
        })
    )).pipe(
      map((res: any) => {
        if (res.error) throw res.error;
        return res;
      }),
      retry({ count: 2, delay: 1000 }),
      switchMap((res: any) => {
        if (group) {
          const items = (res.data.data as any[]).map(({ ethscriptionNumber, ...item }) => ({ ...item, groupNumber: ethscriptionNumber ?? null }) as MarketItem);
          return this.withItemCollections(items).pipe(
            map((data) => ({ data, total: res.data.total_count })),
          );
        }
        return this.attributesSvc.getAttributes(slug).pipe(
          map((attributes) => {
            const data = res.data;
            return {
              data: data.data.map((item: MarketItem) => ({
                ...item,
                attributes: attributes?.[item.sha] || [],
              } as MarketItem)),
              total: data.total_count
            }
          }),
        )
      }),
      catchError((err) => {
        return of({ data: [], total: 0 });
      })
    );
  }

  /**
   * Fetches mint progress for a collection
   * @param slug Collection slug
   */
  fetchMintProgress(slug: string): Observable<number> {
    if (!slug) return of(0);

    const query = supabase
      .from('ethscriptions' + this.suffix)
      .select('*', { count: 'exact', head: true })
      .eq('slug', slug);

    const fetch$ = from(query).pipe(
      // tap((res: any) => console.log('fetchMintProgress', res)),
      map((res: any) => res.count || 0),
    );

    return merge(
      fetch$,
      this.watchEthscriptionsBySlug(slug).pipe(
        switchMap(() => fetch$)
      )
    );
  }

  ////////////////////////////////////////////////////////
  // AUCTIONS ////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  auctionChannels = new Map<number, Observable<any>>();
  watchAuctionBids(auctionId: number): Observable<any[]> {
    if (!auctionId) return of([]);

    if (this.auctionChannels.has(auctionId)) {
      return this.auctionChannels.get(auctionId)!;
    }

    const channel$ = new Observable<void>((subscriber) => {
      const channel = this.openChannel(`auctionBids_changes__${auctionId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'auctionBids' + this.suffix, filter: `auctionId=eq.${auctionId}` }, (payload: any) => {
          // Realtime filters take one column, so other auction houses' auction with this number are skipped here
          if (payload.new?.auctionHouse && payload.new.auctionHouse !== environment.auctionHouseAddress) return;
          subscriber.next();
        })
        .subscribe(status => {
          if (status === 'SUBSCRIBED') subscriber.next();
        });

      return () => {
        channel.unsubscribe();
        this.auctionChannels.delete(auctionId);
      };
    });
    const watchStream$ = channel$.pipe(
      startWith(undefined),
      switchMap(() => this.fetchAuctionBids(auctionId)),
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    this.auctionChannels.set(auctionId, watchStream$);
    return watchStream$;
  }

  private fetchAuctionBids(auctionId: number): Observable<any[]> {
    if (!auctionId) return of([]);

    // Each auction house numbers its auctions from 1, so a number only means something with its house
    const query = supabase
      .from('auctionBids' + this.suffix)
      .select('*')
      .eq('auctionHouse', environment.auctionHouseAddress)
      .eq('auctionId', auctionId);

    return from(query).pipe(
      filter(({ error }) => !error),
      map(res => (res.data ?? []).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())),
      catchError(() => EMPTY),
    );
  }

  ////////////////////////////////////////////////////////
  // USD /////////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches the current USD price of ETH from CoinGecko, or Coinbase if that fails. Neither needs
   * an API key. Returns 0 if both fail.
   */
  fetchUSDPrice(): Observable<number> {
    const coinbase = this.http.get('https://api.coinbase.com/v2/prices/ETH-USD/spot').pipe(
      map((res: any) => Number(res?.data?.amount) || 0),
      catchError(() => of(0)),
    );

    return this.http.get('https://api.coingecko.com/api/v3/simple/price', {
      params: { ids: 'ethereum', vs_currencies: 'usd' }
    }).pipe(
      map((res: any) => Number(res?.ethereum?.usd) || 0),
      catchError(() => of(0)),
      switchMap((price) => price ? of(price) : coinbase),
    );
  }

  /**
   * Fetches merkle proofs for a token
   * @param hashId Token hash ID
   */
  fetchProofs(hashId: string): Observable<any> {
    return this.http.get(`http://localhost:3000/merkle-proofs`, {
      params: {
        leaf: hashId
      },
      responseType: 'text'
    });
  }

  /**
   * Fetches leaderboard data
   */
  fetchLeaderboard(): Observable<any> {
    return from(from(supabase.rpc('fetch_leaderboard' + this.suffix))).pipe(
      map((res: any) => res.data),
    );
  }

  ////////////////////////////////////////////////////////
  // COMMENTS ////////////////////////////////////////////
  ////////////////////////////////////////////////////////

  /**
   * Fetches comments for a given topic
   * @param rootTopic Topic to fetch comments for
   */
  async fetchComments(rootTopic: string): Promise<CommentWithReplies[]> {
    if (!rootTopic) return [];

    // Helper function to fetch comments for a given topic
    const fetchReplies = async (topic: string): Promise<CommentWithReplies[]> => {
      const { data, error } = await supabase
        .from('comments' + this.suffix)
        .select('*')
        .eq('topic', topic.toLowerCase())
        // .eq('deleted', false)
        .order('createdAt', { ascending: false });

      if (error || !data) return [];

      // For each comment, recursively fetch its replies
      const commentsWithReplies = await Promise.all(
        data.map(async (comment) => {
          const replies = await fetchReplies(comment.id);
          return {
            ...comment,
            replies: replies.length > 0 ? replies : undefined
          };
        })
      );

      return commentsWithReplies;
    };

    // Start fetching from the root topic
    return await fetchReplies(rootTopic.toLowerCase());
  }

  /**
   * Fetches comment changes for a given topic
   * @param topics Array of topics to fetch changes for
   */
  getCommentChanges(topics: string[]): Observable<void> {
    // console.log('getCommentChanges', topics);
    const table = 'comments' + this.suffix;

    const isInserted = (payload: RealtimePostgresInsertPayload<{
      [key: string]: any;
    }>, topics: string[]) => {
      const topic = payload.new.topic || payload.new.id;
      return topics.includes(topic);
    };

    const isUpdated = (payload: RealtimePostgresUpdatePayload<{
      [key: string]: any;
    }>, topics: string[]) => {
      const topic = payload.new.topic || payload.new.id;
      return topics.includes(topic);
    };

    return new Observable(subscriber => {
      const subscription = this.openChannel('comments')
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table },
          (payload) => {
            if (isInserted(payload, topics)) subscriber.next();
          }
        )
        .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table },
          (payload) => {
            if (isUpdated(payload, topics)) subscriber.next();
          }
        )
        .subscribe();

      return () => subscription.unsubscribe();
    });
  }

  /**
   * Fetches user avatar for a given address
   * @param address User address
   */
  async getUserAvatar(address: string): Promise<string> {
    const { data, error } = await supabase
      .from('ethscriptions' + this.suffix)
      .select('*')
      .eq('owner', address.toLowerCase())
      .limit(1);

    if (error) return '';
    return data[0]?.sha || '';
  }
}

/**
 * An ethscription's creation and transfers from the ethscriptions API, newest first, as transaction
 * history rows. Its first transfer (in its own creation transaction) is the creation. The API
 * doesn't say what ETH changed hands, so there are no amounts.
 */
function externalHistory(result: any): Event[] | null {
  const transfers: any[] = Array.isArray(result?.ethscription_transfers) ? result.ethscription_transfers : [];
  if (!transfers.length) return null;

  const order = (t: any) => [Number(t.block_number), Number(t.transaction_index), Number(t.transfer_index ?? 0)];
  const sorted = [...transfers].sort((a, b) => {
    const [x, y] = [order(a), order(b)];
    return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
  });

  return sorted.map((t) => {
    const created = t.transaction_hash === result.transaction_hash && Number(t.transfer_index ?? 0) === 0;
    return {
      blockHash: t.block_blockhash ?? '',
      blockNumber: t.block_number != null ? Number(t.block_number) : null,
      blockTimestamp: t.block_timestamp ? new Date(Number(t.block_timestamp) * 1000).toISOString() : null,
      from: (t.from_address ?? '').toLowerCase(),
      to: (t.to_address ?? '').toLowerCase(),
      hashId: result.transaction_hash,
      sha: (result.content_sha ?? '').replace('0x', ''),
      id: 0,
      txHash: t.transaction_hash,
      txId: `${t.transaction_hash}-${t.transfer_index ?? 0}`,
      txIndex: t.transaction_index != null ? String(t.transaction_index) : null,
      value: null,
      type: created ? 'created' : 'transfer',
      venue: 'native-ethscriptions',
    } as Event;
  });
}

/** A profile inscription (api.ethscriptions.com's ethscription) as a WalletProfile; null if it isn't one */
function parseWalletProfile(item: any): WalletProfile | null {
  let json: any;
  try {
    const bytes = Uint8Array.from(atob(item.b64_content ?? ''), (c) => c.charCodeAt(0));
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  return parseProfileJson(json, item.transaction_hash);
}

/** A profile's JSON (inscribed in transaction `hashId`) as a WalletProfile; null if it says nothing */
export function parseProfileJson(json: any, hashId: unknown): WalletProfile | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;

  const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;
  const links: { title?: unknown; url?: unknown }[] = Array.isArray(json.links) ? json.links.filter((link: any) => link && typeof link === 'object') : [];
  // By their titles first: a website can be an X link too (an alt account)
  const titled = (title: RegExp) => links.find((link) => typeof link.title === 'string' && title.test(link.title.trim()));
  const webUrl = (value: unknown) => {
    const url = typeof value === 'string' ? value.trim() : '';
    const withScheme = url && !/^[a-z]+:/i.test(url) ? `https://${url}` : url;
    return /^https?:\/\/[^\s]+$/i.test(withScheme) ? withScheme : null;
  };
  const websiteLink = titled(/^website$/i);
  const twitter = profileXUrl(titled(/^(?:twitter|x)$/i)?.url)
    ?? links.filter((link) => link !== websiteLink).map((link) => profileXUrl(link.url)).find((url) => url) ?? null;
  const website = webUrl(websiteLink?.url)
    ?? links.filter((link) => !profileXUrl(link.url)).map((link) => webUrl(link.url)).find((url) => url) ?? null;

  const profile: WalletProfile = {
    hashId: String(hashId).toLowerCase(),
    name: text(json.name, 60),
    image: profileImageUrl(json.image),
    banner: profileImageUrl(json.banner),
    imageHashId: profileEthscription(json.image),
    description: text(json.description, 2000),
    twitter,
    website,
    json,
  };
  return profile.name || profile.image || profile.banner || profile.description || twitter || website ? profile : null;
}

/**
 * A profile picture or banner as an <img> URL: an ethscription (esc://ethscriptions/<hash>/data,
 * or its ethscriptions.com page) from api.ethscriptions.com, a data: image, or a web address
 */
function profileImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const url = value.trim();
  const ethscription = profileEthscription(url);
  if (ethscription) return `https://api.ethscriptions.com/v2/ethscriptions/${ethscription}/data`;
  if (/^data:image\//i.test(url)) return url;
  if (/^https?:\/\/[^\s"']+$/i.test(url)) return url;
  return null;
}

/**
 * The ethscription a profile picture or banner is (esc://ethscriptions/<hash>/data, or its
 * ethscriptions.com page, or its api.ethscriptions.com content), as its lowercase hash; or null
 */
function profileEthscription(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const hash = /^(?:esc:\/\/ethscriptions\/|https?:\/\/(?:www\.)?ethscriptions\.com\/ethscriptions\/|https?:\/\/api(?:-v2)?\.ethscriptions\.com\/(?:v2\/)?(?:api\/)?ethscriptions\/)(0x[0-9a-f]{64})/i.exec(value.trim())?.[1];
  return hash ? hash.toLowerCase() : null;
}

/** https://x.com/<handle> from a Twitter or X link (written however), or null */
function profileXUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const handle = /(?:^|[/.@])(?:twitter|x)\.com\/+@?([a-z0-9_]{1,15})(?:[/?#]|$)/i.exec(value.trim())?.[1];
  return handle ? `https://x.com/${handle}` : null;
}
