import { Component, computed, input, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { RouterModule } from '@angular/router';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';

import { distinctUntilChanged, map, of, switchMap } from 'rxjs';

import { LazyImageModule } from '@/modules/lazy-image.module';
import { Collection, TopSale } from '@/models/data.state';
import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';

/** The collection's top 10 sales of all time */
const COUNT = 10;

/**
 * A collection's 10 biggest sales, in Recent Activity's cards: one row across the page, with the
 * same edges as the grids above and below it, or scrolling sideways where 10 don't fit (phones).
 * Hidden when the collection has fewer than 10 sales.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  selector: 'app-top-sales',
  imports: [DatePipe, RouterModule, LazyImageModule],
  templateUrl: './top-sales.component.html',
  styleUrls: ['./top-sales.component.scss']
})
export class TopSalesComponent {

  collection = input<Collection | null>();

  private sales = toSignal(toObservable(this.collection).pipe(
    map((collection) => collection?.slug),
    distinctUntilChanged(),
    switchMap((slug) => slug ? this.dataSvc.fetchTopSales(slug, COUNT) : of([] as TopSale[])),
  ), { initialValue: [] as TopSale[] });

  /** The sales, or none when there aren't 10 */
  shown = computed(() => {
    const sales = this.sales();
    return sales.length >= COUNT ? sales : [];
  });

  hasTransparentBackground = computed(() => this.collection()?.defaultBackground === null);
  imageBackgroundColor = computed(() => normalizeDefaultBackground(this.collection()?.defaultBackground));

  constructor(public dataSvc: DataService) {}
}
