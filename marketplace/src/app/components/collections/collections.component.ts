import { Component, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { RouterLink } from '@angular/router';

import { Store } from '@ngrx/store';
import { GlobalState } from '@/models/global-state';

import { DataService } from '@/services/data.service';
import { SortOption } from '@/models/sorts.model';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { NOMORELABS_SLUGS } from '@/constants/nomorelabs';

import { MarketItemGridComponent } from '../market-item-grid/market-item-grid.component';
import { selectCollections } from '@/state/data/data-state.selectors';
import { filter, map } from 'rxjs';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    NgTemplateOutlet,
    RouterLink,

    MarketItemGridComponent
  ],
  selector: 'app-collections',
  templateUrl: './collections.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './collections.component.scss'
})
export class CollectionsComponent {

  /**
   * In sections, like the collection dropdown: NoMoreLabs' own, then the curated ones. Hidden
   * collections are only found by their URL.
   */
  sections$ = this.store.select(selectCollections).pipe(
    filter(collections => !!collections),
    map((collections) => collections.filter((collection) => !collection.hidden)),
    map((collections) => [
      { label: 'NoMoreLabs Collections', collections: collections.filter((c) => NOMORELABS_SLUGS.has(c.slug)) },
      { label: 'Curated Collections', collections: collections.filter((c) => !NOMORELABS_SLUGS.has(c.slug)) },
    ]),
  );

  SortOption = SortOption;

  /** One column for each preview, up to the ten a row holds (none yet: ten loading placeholders) */
  previewColumns(previews?: unknown[] | null): number {
    const count = previews?.length ?? 0;
    return count ? Math.min(count, 10) : 10;
  }

  imageBackgroundColor(collection: { defaultBackground?: string | null }): string | null {
    return normalizeDefaultBackground(collection.defaultBackground);
  }

  constructor(
    private dataSvc: DataService,
    private store: Store<GlobalState>
  ) {

  }

}
