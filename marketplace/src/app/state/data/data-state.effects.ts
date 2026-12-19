import { Injectable } from '@angular/core';
import { Router } from '@angular/router';
import { Store } from '@ngrx/store';
import { getRouterSelectors } from '@ngrx/router-store';

import { Actions, createEffect, ofType } from '@ngrx/effects';

import { GlobalState } from '@/models/global-state';

import { DataService } from '@/services/data.service';
import { isGroupSlug } from '@/constants/collection-groups';

import * as appStateActions from '@/state/app/app-state.actions';

import * as dataStateActions from '@/state/data/data-state.actions';
import * as dataStateSelectors from '@/state/data/data-state.selectors';

import * as marketStateSelectors from '@/state/market/market-state.selectors';
import * as marketStateActions from '@/state/market/market-state.actions';

import { EMPTY, distinctUntilChanged, filter, map, switchMap, take, tap, withLatestFrom } from 'rxjs';

@Injectable()
export class DataStateEffects {

  fetchCollections$ = createEffect(() => this.actions$.pipe(
    ofType(dataStateActions.fetchCollections),
    switchMap(() => this.dataSvc.fetchCollections().pipe(
      map((collections) => dataStateActions.setCollections({ collections })),
    )),
  ));

  /** The collection groups (sub100, sub1k …), fetched with the collections */
  fetchGroups$ = createEffect(() => this.actions$.pipe(
    ofType(dataStateActions.fetchCollections),
    switchMap(() => this.dataSvc.fetchCollectionGroups()),
    map((groups) => dataStateActions.setGroups({ groups })),
  ));

  fetchDisabledCollections$ = createEffect(() => this.actions$.pipe(
    ofType(appStateActions.setWalletAddress),
    switchMap(({ walletAddress }) => this.store.select(dataStateSelectors.selectCollections).pipe(
      filter((collections) => collections.length > 0),
      take(1),
      switchMap((collections) => this.dataSvc.fetchDisabledCollections().pipe(
        filter(disabledCollections => disabledCollections.length > 0),
        map((disabledCollections) => {
          const adminCollections = disabledCollections.filter(collection =>
            collection.adminAddress?.some((address: string) => address?.toLowerCase() === walletAddress?.toLowerCase())
          );
          return dataStateActions.setCollections({
            collections: [...collections, ...adminCollections]
          });
        }),
      )),
    )),
  ));

  // A collection's page, or a collection group's
  setActiveCollection$ = createEffect(() => this.actions$.pipe(
    ofType(
      dataStateActions.setCollections,
      dataStateActions.setGroups,
      marketStateActions.setMarketSlug,
    ),
    withLatestFrom(
      this.store.select(dataStateSelectors.selectCollections),
      this.store.select(dataStateSelectors.selectGroups),
      this.store.select(marketStateSelectors.selectMarketSlug),
    ),
    // No collection (null): none active, or the last one's would stay
    filter(([, collections, groups, slug]) => slug === null || collections.some((c) => c.slug === slug) || groups.some((g) => g.slug === slug)),
    map(([, collections, groups, slug]) => slug === null ? null : collections.find((c) => c.slug === slug) ?? groups.find((g) => g.slug === slug)!),
    map((activeCollection) => dataStateActions.setActiveCollection({ activeCollection: activeCollection && { ...activeCollection } }))
  ));

  /**
   * A collection page whose collection doesn't exist (a typo, a renamed collection): the home page,
   * not a blank one waiting for it. A hidden collection exists too: it waits there for an admin's
   * wallet to add it.
   */
  redirectUnknownCollection$ = createEffect(() => this.store.select(getRouterSelectors().selectRouteParam('slug')).pipe(
    distinctUntilChanged(),
    switchMap((slug) => !slug || isGroupSlug(slug) ? EMPTY : this.store.select(dataStateSelectors.selectCollections).pipe(
      filter((collections) => collections.length > 0),
      take(1),
      filter((collections) => !collections.some((c) => c.slug === slug)),
      switchMap(() => this.dataSvc.fetchDisabledCollections().pipe(take(1))),
      filter((hidden) => !hidden.some((c) => c.slug === slug)),
      tap(() => this.router.navigate(['/'], { replaceUrl: true })),
    )),
  ), { dispatch: false });

  fetchLeaderboard$ = createEffect(() => this.actions$.pipe(
    ofType(dataStateActions.fetchLeaderboard),
    switchMap(() => this.dataSvc.fetchLeaderboard()),
    map((leaderboard) => dataStateActions.setLeaderboard({ leaderboard })),
  ));

  constructor(
    private store: Store<GlobalState>,
    private actions$: Actions,
    private dataSvc: DataService,
    private router: Router,
  ) {}
}
