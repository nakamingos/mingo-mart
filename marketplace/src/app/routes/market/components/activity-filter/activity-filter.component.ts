import { ChangeDetectionStrategy, Component } from '@angular/core';
import { FormsModule } from '@angular/forms';

import { NgSelectModule } from '@ng-select/ng-select';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { WalletActivityFilter } from '@/models/wallet-activity';
import { MarketViewService } from '@/services/market-view.service';

/** The wallet activity's Filter menu, in the Sort menu's place on Owned pages */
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

  readonly filters: WalletActivityFilter[] = [
    { label: 'Bought', kinds: ['bought'] },
    { label: 'Sold', kinds: ['sold'] },
    { label: 'Sent', kinds: ['sent'] },
    { label: 'Received', kinds: ['received'] },
    { label: 'Offered', kinds: ['offered'] },
    { label: 'Offer Withdrawn', kinds: ['offer-withdrawn'] },
    // Into a market's escrow, and back out of it unsold
    { label: 'Escrow', kinds: ['escrow', 'withdrawn'] },
    { label: 'Created', kinds: ['created'] },
    { label: 'Auctions', kinds: ['auction'] },
    { label: 'Wrapped', kinds: ['wrapped'] },
    { label: 'Unwrapped', kinds: ['unwrapped'] },
  ];

  constructor(public marketView: MarketViewService) {}
}
