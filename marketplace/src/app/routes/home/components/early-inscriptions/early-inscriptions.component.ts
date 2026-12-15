import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { HomeEarlyGroup } from '@/models/home';
import { formatCount, formatEth } from '@/utils/format-numbers';

/** How each group looks: its badge, its name, and how long its bar is (as in the template) */
const LOOKS: Record<number, { badge: string; name: string; width: number }> = {
  100: { badge: '100', name: 'sub100', width: 14 },
  1000: { badge: '1k', name: 'sub1k', width: 42 },
  10000: { badge: '10k', name: 'sub10k', width: 71 },
  100000: { badge: '100k', name: 'sub100k', width: 100 },
};

/**
 * Early inscriptions: the collections' items numbered under 100, 1,000, 10,000 and 100,000
 * (ethscription numbers), each group including the ones under it. A bar per group, as long as its
 * group on a log scale (its number marked under its end), with how many of its items are for sale
 * (out of the group's size) and, when any are, the floor. Each bar opens its group's page.
 */
@Component({
  selector: 'app-early-inscriptions',
  standalone: true,
  imports: [RouterModule],
  templateUrl: './early-inscriptions.component.html',
  styleUrls: ['./early-inscriptions.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EarlyInscriptionsComponent {

  groups = input.required<HomeEarlyGroup[]>();

  bars = computed(() => this.groups()
    .filter((group) => LOOKS[group.under])
    .map((group) => ({ ...group, ...LOOKS[group.under] }))
  );

  count = formatCount;
  eth = formatEth;
}
