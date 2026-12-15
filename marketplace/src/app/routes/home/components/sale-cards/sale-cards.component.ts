import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { Collection } from '@/models/data.state';
import { HomeSale } from '@/models/home';
import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { formatEth } from '@/utils/format-numbers';

import { CollectionPopupDirective } from '../collection-popup/collection-popup.directive';

/**
 * The latest sales across every collection, one card each (198px wide in the template). Resting
 * the pointer on a card's collection opens the collection's pop-up.
 */
@Component({
  selector: 'app-sale-cards',
  standalone: true,
  imports: [RouterModule, CollectionPopupDirective],
  templateUrl: './sale-cards.component.html',
  styleUrls: ['../cards.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SaleCardsComponent {

  sales = input<HomeSale[]>([]);
  collections = input<Map<string, Collection>>(new Map());

  eth = formatEth;

  constructor(public dataSvc: DataService) {}

  collection(sale: HomeSale): Collection | undefined {
    return this.collections().get(sale.slug);
  }

  imageBackgroundColor(sale: HomeSale): string | null {
    return normalizeDefaultBackground(this.collection(sale)?.defaultBackground);
  }

  imageUrl(sha: string): string {
    return `${this.dataSvc.staticUrl}/static/images/${sha}`;
  }
}
