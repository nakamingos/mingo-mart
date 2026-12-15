import { ChangeDetectionStrategy, Component } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

import { Store } from '@ngrx/store';

import { GlobalState } from '@/models/global-state';
import * as appStateActions from '@/state/app/app-state.actions';

/**
 * Draft, until the market charges a fee (with a 0% fee, sales earn no points): how points work,
 * styled like the side panel's Points Leaderboard button, with the header's logo and its hover. Its
 * button opens the leaderboard in the side panel.
 *
 * Points per sale (MingoMartMarket): one for every 0.00001 ETH of fee, half to the seller and half
 * to the buyer (the buyer gets the odd one).
 */
@Component({
  selector: 'app-points-banner',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './points-banner.component.html',
  styleUrls: ['./points-banner.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class PointsBannerComponent {

  constructor(private store: Store<GlobalState>) {}

  openLeaderboard(): void {
    this.store.dispatch(appStateActions.setActiveMenuNav({ activeMenuNav: 'leaderboard' }));
    this.store.dispatch(appStateActions.setMenuActive({ menuActive: true }));
  }
}
