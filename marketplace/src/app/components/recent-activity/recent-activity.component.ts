import { Component, ElementRef, computed, effect, input, untracked, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { RouterModule } from '@angular/router';
import { FormsModule, ReactiveFormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { NgSelectModule } from '@ng-select/ng-select';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { TimeagoModule } from 'ngx-timeago';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';

import { DataService } from '@/services/data.service';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';

import { EventType, GlobalState, TxFilterItem } from '@/models/global-state';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';

import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import * as appStateSelectors from '@/state/app/app-state.selectors';

import { Collection } from '@/models/data.state';
import { combineLatest, firstValueFrom, map } from 'rxjs';

import { ActivityGroup, visibleActivity } from './activity-groups';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { Event } from '@/models/db';
import { getExternalEscrow } from '@/constants/escrow-venues';
import { ArtworkContrastDirective } from '@/directives/artwork-contrast.directive';
import { isCreatedForSomeoneElse } from '@/constants/created-for';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    ArtworkContrastDirective,
    TimeagoModule,
    NgSelectModule,
    ReactiveFormsModule,
    FormsModule,

    VenueLogoComponent,

    FitDropdownDirective,
    WalletAddressDirective,
    AddressVenueLogoComponent,
    WeiToEthPipe,
  ],
  selector: 'app-recent-activity',
  templateUrl: './recent-activity.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./recent-activity.component.scss']
})
export class RecentActivityComponent {

  readonly pageSize = 24;

  @ViewChild('scroller') scroller!: ElementRef<HTMLDivElement>;

  collection = input.required<Collection | null>();

  /** Several can be picked; none picked shows everything */
  txFilters: TxFilterItem[] = [
    { label: 'Offered', value: 'HashOffered' },
    { label: 'Sold', value: 'HashBought' },
    { label: 'Transferred', value: 'transfer' },
    { label: 'Created', value: 'created' },
    // Started, bid on, and won (or ended without bids)
    { label: 'Auctions', value: 'AuctionCreated', types: ['AuctionCreated', 'AuctionBid', 'AuctionSettled'] },
    { label: 'Wrapped', value: 'wrapped' },
    { label: 'Unwrapped', value: 'unwrapped' },
    // { label: 'Bid Entered', value: 'HashBidEntered' },
    // { label: 'Bid Withdrawn', value: 'HashBidWithdrawn' },
    // { label: 'Bridged', value: 'bridgeOut' },
    // { label: 'Bridged', value: 'bridgeIn' },

    // { label: 'Escrowed', value: 'escrow' },
    // { label: 'Offer Withdrawn', value: 'HashOfferWithdrawn' },
  ];

  activeTxFilters: EventType[] = [];

  /** Changes only when the collection does, not when its data refreshes */
  private slug = computed(() => this.collection()?.slug);

  labels: any = {
    HashOffered: 'Offered',
    HashBought: 'Bought',
    transfer: 'Transferred to',
    created: 'Created by',
    bridgeOut: 'Bridged (Locked) by',
    bridgeIn: 'Bridged (Unlocked) by',
    AuctionCreated: 'Auction by',
    AuctionBid: 'Auction Bid',
    AuctionSettled: 'Auction Settled',
    wrapped: 'Wrapped by',
    unwrapped: 'Unwrapped by',
    // escrow: 'Escrowed by',
    // HashBidEntered: 'Bid entered',
    // HashBidWithdrawn: 'Bid withdrawn',
    // HashNoLongerForSale: 'Offer withdrawn',
  };

  /** A bundle's cards (several items from one Emblem vault) */
  bundleLabels: any = {
    HashOffered: 'Offered Bundle',
    HashBought: 'Bought Bundle',
    transfer: 'Transferred Bundle to',
    wrapped: 'Wrapped Bundle by',
    unwrapped: 'Unwrapped Bundle by',
  };

  usd$ = this.store.select(dataStateSelectors.selectUsd);
  /** One card per event, except a bundle's events, which share cards (see groupActivity) */
  groups$ = combineLatest([
    this.store.select(dataStateSelectors.selectEvents),
    this.store.select(dataStateSelectors.selectEventsLookahead),
  ]).pipe(
    map(([events, lookahead]) => events ? visibleActivity(events, lookahead) : null),
  );
  showViewMore$ = this.store.select(dataStateSelectors.selectHasMoreEvents);

  constructor(
    private store: Store<GlobalState>,
    public dataSvc: DataService
  ) {
    // The picks aren't kept: every collection starts on All (the page is reused between them)
    effect(() => {
      this.slug();
      untracked(() => {
        this.activeTxFilters = [];
        this.store.dispatch(appStateActions.setEventTypeFilter({ eventTypeFilter: [] }));
      });
    });
  }

  setActiveTxFilters(filters: TxFilterItem[]): void {
    this.store.dispatch(appStateActions.setEventTypeFilter({ eventTypeFilter: filters.flatMap((filter) => filter.types ?? [filter.value]) }));
    this.scroller?.nativeElement?.scrollTo({ left: 0, top: 0 });
  }

  async paginateEvents() {
    const page$ = this.store.select(appStateSelectors.selectEventPage);
    const page = await firstValueFrom(page$);
    // console.log('paginateEvents', page, page + 1);
    this.store.dispatch(appStateActions.setEventPage({ page: page + 1 }));
  }

  resetPagination() {
    this.store.dispatch(appStateActions.setEventPage({ page: 0 }));
    this.scroller?.nativeElement?.scrollTo({ left: 0, top: 0 });
  }

  label(group: ActivityGroup): string {
    const type = group.event.type!;
    if (type === 'created' && isCreatedForSomeoneElse(group.event)) return 'Created for';
    // An auction settled with a winner is recorded as a sale on our auction house
    if (type === 'HashBought' && group.event.venue === 'mingomart-auction') return 'Auction Won';
    return (group.items.length > 1 && this.bundleLabels[type]) || this.labels[type];
  }

  activityVenue(event: Event) {
    return event.type === 'transfer' ? (getExternalEscrow(event.from)?.venue ?? event.venue) : event.venue;
  }

  private collectionsBySlug = toSignal(this.store.select(dataStateSelectors.selectCollections).pipe(
    map((collections) => new Map(collections.map((collection) => [collection.slug, collection]))),
  ), { initialValue: new Map<string, Collection>() });

  /** The collection's background, or on a collection group's page the item's own collection's */
  private backgroundOf(slug?: string): string | null | undefined {
    const collection = this.collection();
    return (collection?.group && slug ? this.collectionsBySlug().get(slug) : collection)?.defaultBackground;
  }

  hasTransparentBackground(slug?: string): boolean {
    return normalizeDefaultBackground(this.backgroundOf(slug)) === 'transparent';
  }

  imageBackgroundColor(slug?: string): string | null {
    return normalizeDefaultBackground(this.backgroundOf(slug));
  }
}
