import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { formatEth } from '@/utils/format-numbers';

/**
 * A sale at a glance (the template's Live and Top Sales pop-ups; float it with app-floating): the
 * item's picture, name and collection, then Sold and the price.
 */
@Component({
  selector: 'app-sale-popup',
  standalone: true,
  templateUrl: './sale-popup.component.html',
  styleUrls: ['./sale-popup.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SalePopupComponent {

  imageUrl = input.required<string>();
  imageBackground = input<string | null>(null);
  itemName = input('');
  collectionName = input('');
  /** In ETH */
  value = input(0);

  eth = formatEth;
}
