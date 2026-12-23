import { Injectable } from '@angular/core';
import { Location } from '@angular/common';

import { Store } from '@ngrx/store';
import { getRouterSelectors } from '@ngrx/router-store';
import { take } from 'rxjs';

import { GlobalState } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { SortOption } from '@/models/sorts.model';
import { SORT_PARAM, defaultSortFor } from '@/constants/sorts';

import * as marketStateActions from '@/state/market/market-state.actions';

/**
 * A grid page's sort, kept in its URL (?sort=floor-high) so a link, a reload or Back brings it
 * back. The default sort leaves the URL clean. Like the attribute filters, the URL is rewritten in
 * place (no navigation, so nothing is fetched again, and no history entry per pick); the route
 * effect reads it when a page opens.
 */
@Injectable({ providedIn: 'root' })
export class MarketSortService {

  constructor(
    private store: Store<GlobalState>,
    private location: Location,
  ) {}

  setSort(sort: SortOption): void {
    this.store.select(getRouterSelectors().selectRouteParams).pipe(take(1)).subscribe((routeParams) => {
      // The wallet page (/<address>) has no market type in its route
      const isWalletPage = !routeParams['marketType'] && !!routeParams['address'];
      const marketType = (isWalletPage ? 'owned' : routeParams['marketType']) as MarketType;
      const isDefault = sort === defaultSortFor(isWalletPage, marketType);

      const [path, query] = this.location.path().split('?');
      const params = new URLSearchParams(query ?? '');
      if (isDefault) params.delete(SORT_PARAM);
      else params.set(SORT_PARAM, sort);
      this.location.replaceState(path, params.toString());

      this.store.dispatch(marketStateActions.setActiveSort({ activeSort: sort }));
    });
  }

  /** The URL's sort parameter, or null (for links and URL rewrites that should keep it) */
  currentParam(): string | null {
    const query = this.location.path().split('?')[1];
    return new URLSearchParams(query ?? '').get(SORT_PARAM);
  }
}
