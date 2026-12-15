import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { Collection } from '@/models/data.state';
import { HomeCollection } from '@/models/home';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { COLLECTION_BANNERS } from '@/constants/collection-banners';
import { formatCount, formatEth } from '@/utils/format-numbers';

/**
 * A collection at a glance (the template's collection pop-up; float it with app-floating): its
 * banner with its picture, name and size, then its floor, how many are listed, its 24-hour volume
 * and how many wallets own its items.
 */
@Component({
  selector: 'app-collection-popup',
  standalone: true,
  templateUrl: './collection-popup.component.html',
  styleUrls: ['./collection-popup.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CollectionPopupComponent {

  collection = input.required<Collection>();
  stats = input<HomeCollection | undefined>();
  /** Unique owners: undefined while loading, null if they couldn't be counted */
  owners = input<number | null | undefined>();

  banner = computed(() => COLLECTION_BANNERS[this.collection().slug]);
  avatarBackground = computed(() => normalizeDefaultBackground(this.collection().defaultBackground));

  eth = formatEth;
  count = formatCount;

  /** A banner of a pixel or so (Darknezz's) is stretched over the header instead */
  fitBanner(event: Event): void {
    const image = event.target as HTMLImageElement;
    image.classList.toggle('stretch', image.naturalWidth < 8 || image.naturalHeight < 8);
  }
}
