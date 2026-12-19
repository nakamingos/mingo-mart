import { Component, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, Router, RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';
import { GlobalState } from '@/models/global-state';

import { combineLatest, firstValueFrom, map } from 'rxjs';
import { getRouterSelectors } from '@ngrx/router-store';

import { Web3Service } from '@/services/web3.service';

import { MarketType } from '@/models/market.state';
import { normalizeDefaultBackground } from '@/constants/background-color';

import * as dataStateSelectors from '@/state/data/data-state.selectors';
import { selectMarketSlug } from '@/state/market/market-state.selectors';
import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import { NOMORELABS_SLUGS } from '@/constants/nomorelabs';


@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    NgTemplateOutlet,
    RouterModule,
  ],
  selector: 'app-collections-dropdown',
  templateUrl: './collections-dropdown.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './collections-dropdown.component.scss'
})
export class CollectionsDropdownComponent {

  collections$ = this.store.select(dataStateSelectors.selectCollections);
  /**
   * The collections in sections: NoMoreLabs' own, then the curated ones (everything else). Hidden
   * collections are only found by their URL.
   */
  sections$ = this.collections$.pipe(
    map((all) => all.filter((collection) => !collection.hidden)),
    map((collections) => [
      { label: 'NoMoreLabs', collections: collections.filter((c) => NOMORELABS_SLUGS.has(c.slug)) },
      { label: 'Curated', collections: collections.filter((c) => !NOMORELABS_SLUGS.has(c.slug)) },
    ]),
  );
  /** The collection groups (sub100 …), in their own section */
  groups$ = this.store.select(dataStateSelectors.selectGroups);
  activeCollection$ = this.store.select(dataStateSelectors.selectActiveCollection);
  dropdownActive$ = this.store.select(appStateSelectors.selectCollectionsMenuActive);
  /**
   * The wallet page (/<address or ENS>) and the home page have every collection, and an item in none
   * is in none of them: the button says Mingo Mart
   */
  isWalletPage$ = combineLatest([
    this.store.select(getRouterSelectors().selectRouteData),
    this.store.select(selectMarketSlug),
  ]).pipe(
    map(([data, slug]) => data?.['walletPage'] === true || data?.['allCollections'] === true || slug === null),
  );

  imageBackgroundColor(defaultBackground?: string | null): string | null {
    return normalizeDefaultBackground(defaultBackground);
  }

  constructor(
    private store: Store<GlobalState>,
    public route: ActivatedRoute,
    public router: Router,
    private web3Svc: Web3Service,
  ) {}

  async toggleDropdown(): Promise<void> {
    const isActive = await firstValueFrom(
      this.store.select(appStateSelectors.selectCollectionsMenuActive)
    );
    this.store.dispatch(appStateActions.setCollectionsMenuActive({ collectionsMenuActive: !isActive }));
  }

  /**
   * Builds the target route for a collection while preserving child routes
   * @param newSlug - The slug of the collection to navigate to
   * @returns Promise resolving to boolean indicating navigation success
   */
  async buildCollectionRoute(newSlug: string): Promise<boolean> {
    const currentRoute = this.router.routerState.snapshot;
    const routeParams = currentRoute.root.children[0].params;
    const queryParams = currentRoute.root.queryParams;

    // From the wallet page: the address's items in that collection
    if (routeParams['address'] && !routeParams['marketType']) {
      const address = await this.web3Svc.resolveAddress(routeParams['address']);
      if (address) return this.router.navigate(['/', newSlug, 'market', 'owned'], { queryParams: { address } });
    }

    const marketType = routeParams['marketType'] as MarketType;
    if (marketType) {
      return this.router.navigate(['/', newSlug, 'market', marketType], {
        queryParams
      });
    }

    return this.router.navigate(['/', newSlug]);
  }
}
