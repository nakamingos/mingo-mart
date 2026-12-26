import { Injectable, signal } from '@angular/core';
import { Location } from '@angular/common';
import { NavigationEnd, Router } from '@angular/router';

import { filter } from 'rxjs';

import { WalletActivityFilter } from '@/models/wallet-activity';

/** The query parameter for a page showing activity (?view=activity) */
export const VIEW_PARAM = 'view';
const ACTIVITY = 'activity';

/**
 * Whether an Owned page shows its wallet's activity, or a For Sale or All page its collection's, in
 * place of the items (the toolbar's ACTIVITY / ITEMS button). Kept in the URL, so a link, a reload or
 * Back brings it back, and not per browser: every page opens on its items. Like the sort (MarketSortService), the URL is rewritten in place.
 */
@Injectable({ providedIn: 'root' })
export class MarketViewService {

  readonly activity = signal<boolean>(this.inUrl());
  /** The kinds of event picked in its Filter menu; null until one is, for what the page starts on */
  readonly activityFilters = signal<WalletActivityFilter[] | null>(null);

  constructor(
    private location: Location,
    private router: Router,
  ) {
    this.router.events.pipe(
      filter((event) => event instanceof NavigationEnd),
    ).subscribe(() => {
      this.activityFilters.set(null);
      this.activity.set(this.inUrl());
    });
  }

  setActivity(on: boolean): void {
    if (on === this.activity()) return;
    const [path, query] = this.location.path().split('?');
    const params = new URLSearchParams(query ?? '');
    if (on) params.set(VIEW_PARAM, ACTIVITY);
    else params.delete(VIEW_PARAM);
    this.location.replaceState(path, params.toString(), this.location.getState());

    this.activityFilters.set(null);
    this.activity.set(on);
  }

  private inUrl(): boolean {
    const query = this.location.path().split('?')[1];
    return new URLSearchParams(query ?? '').get(VIEW_PARAM) === ACTIVITY;
  }
}
