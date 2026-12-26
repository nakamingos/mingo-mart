import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { NgSelectModule } from '@ng-select/ng-select';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { COLLECTION_ACTIVITY_DEFAULT, COLLECTION_ACTIVITY_FILTERS, WALLET_ACTIVITY_FILTERS, WalletActivityFilter } from '@/models/wallet-activity';
import { MarketViewService } from '@/services/market-view.service';

/** The activity's Filter menu, in the Sort menu's place */
@Component({
  selector: 'app-activity-filter',
  standalone: true,
  imports: [
    NgSelectModule,
    FormsModule,

    FitDropdownDirective,
  ],
  templateUrl: './activity-filter.component.html',
  styleUrls: ['../market-sorts/market-sorts.component.scss'],
  changeDetection: ChangeDetectionStrategy.Eager,
})
export class ActivityFilterComponent {

  /** A collection's activity: what's ticked is what shows. A wallet's: none ticked is all of it. */
  readonly collection = input(false);

  /** Ticks or unticks all of a collection's */
  private readonly all: WalletActivityFilter = { label: 'All', kinds: [] };

  readonly options = computed(() => this.collection() ? [this.all, ...COLLECTION_ACTIVITY_FILTERS] : WALLET_ACTIVITY_FILTERS);

  readonly picked = computed(() => {
    const picked = this.marketView.activityFilters();
    if (!this.collection()) return picked ?? [];
    const filters = picked ?? COLLECTION_ACTIVITY_DEFAULT;
    return filters.length === COLLECTION_ACTIVITY_FILTERS.length ? [this.all, ...filters] : filters;
  });

  readonly label = computed(() => {
    const picked = this.picked();
    if (picked.includes(this.all)) return 'All';
    if (this.collection() && !this.marketView.activityFilters()) return 'All but Escrow';
    return picked.length === 1 ? picked[0].label : `${picked.length} selected`;
  });

  constructor(private marketView: MarketViewService) {}

  pick(next: WalletActivityFilter[]): void {
    const hadAll = this.picked().includes(this.all);
    const hasAll = next.includes(this.all);
    if (this.collection() && hadAll !== hasAll) next = hasAll ? COLLECTION_ACTIVITY_FILTERS : [];
    this.marketView.activityFilters.set(next.filter((filter) => filter !== this.all));
  }
}
