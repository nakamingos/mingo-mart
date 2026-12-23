import { Component, ElementRef, afterNextRender, effect, inject, input, signal, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpParams } from '@angular/common/http';
import { CommonModule, Location, TitleCasePipe } from '@angular/common';
import { ActivatedRoute, Router } from '@angular/router';

import { Store } from '@ngrx/store';
import { Actions, ofType } from '@ngrx/effects';

import { NgSelectModule } from '@ng-select/ng-select';
import { NgxSliderModule, Options, ChangeContext } from '@angular-slider/ngx-slider';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { filter, tap, debounceTime, Subject, Subscription } from 'rxjs';

import { FitDropdownDirective } from '@/directives/fit-dropdown.directive';
import { MarqueeDirective } from '@/directives/marquee.directive';

import { AttributesService } from '@/services/attributes.service';
import { GlobalState, TraitFilter } from '@/models/global-state';

import * as appStateActions from '@/state/app/app-state.actions';
import { setActiveTraitFilters } from '@/state/market/market-state.actions';
import { MarketSortService } from '@/services/market-sort.service';
import { SORT_PARAM } from '@/constants/sorts';
import { selectActiveTraitFilters } from '@/state/market/market-state.selectors';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    NgSelectModule,
    NgxSliderModule,
    TitleCasePipe,

    FitDropdownDirective,
    MarqueeDirective,
  ],
  selector: 'app-market-filters',
  templateUrl: './market-filters.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-filters.component.scss']
})

export class MarketFiltersComponent implements OnDestroy {

  slug = input.required<string | undefined>();

  filterData = signal<{ [key: string]: string[] | number[] }>({});
  traitCount!: number;
  objectKeys = Object.keys;

  activeTraitFilters: TraitFilter = {};

  private host = inject<ElementRef<HTMLElement>>(ElementRef);
  private fitObserver?: ResizeObserver;
  private fitWidth = 0;
  rangeFilters: { [key: string]: { min: number; max: number; selectedMin: number; selectedMax: number } } = {};

  // Toggle state for individual numeric filter dropdowns
  numericDropdownStates: { [key: string]: boolean } = {};

  // Debouncing for range slider changes
  private rangeChangeSubject = new Subject<{ key: string; type: 'min' | 'max'; value: number }>();
  private rangeChangeSubscription?: Subscription;

  // Active trait filters from store
  activeTraitFilters$ = this.store.select(selectActiveTraitFilters).pipe(
    filter((filters) => !!filters),
    tap((filters) => {
      const newFilters = { ...filters };
      delete newFilters.address;
      this.activeTraitFilters = this.normalizeTraitFilters(newFilters);
    }),
  );

  constructor(
    private store: Store<GlobalState>,
    public attributesSvc: AttributesService,
    private location: Location,
    private router: Router,
    private marketSortSvc: MarketSortService,
    private route: ActivatedRoute,
    private actions$: Actions,
  ) {
    // Wider dropdowns when a trait's name wouldn't fit (fitColumns)
    effect(() => {
      this.filterData();
      requestAnimationFrame(() => this.fitColumns());
    });
    afterNextRender(() => {
      this.fitObserver = new ResizeObserver(() => {
        const width = this.host.nativeElement.clientWidth;
        if (width === this.fitWidth) return;
        this.fitWidth = width;
        this.fitColumns();
      });
      this.fitObserver.observe(this.host.nativeElement);
    });

    // Set up debounced range change handling
    this.rangeChangeSubscription = this.rangeChangeSubject.pipe(
      debounceTime(300),
      takeUntilDestroyed()
    ).subscribe(({ key, type, value }) => {
      this.applyRangeChange(key, type, value);
    });

    // Listen to global mouseDown actions to close dropdowns when clicking outside
    this.actions$.pipe(
      ofType(appStateActions.mouseDown),
      takeUntilDestroyed()
    ).subscribe((action) => {
      const target = action.event.target as HTMLElement;

      // Check if any dropdowns are open
      const hasOpenDropdowns = Object.values(this.numericDropdownStates).some(isOpen => isOpen);

      if (hasOpenDropdowns) {
        // Check if click was on a dropdown trigger (to allow toggling)
        const isDropdownTrigger = target.closest('.numeric-dropdown-trigger');

        // Check if click was inside any dropdown content
        const isInsideDropdownContent = target.closest('.numeric-dropdown-content');

        // Close dropdowns if click was not on trigger or inside dropdown content
        if (!isDropdownTrigger && !isInsideDropdownContent) {
          this.closeAllNumericDropdowns();
        }
      }
    });

    effect(async () => {
      const slug = this.slug();
      if (!slug) {
        this.filterData.set({});
        return;
      }

      try {
        const filters = await this.attributesSvc.getFilters(slug);
        // console.log('filters', filters);
        this.filterData.set(filters || {});

        // Initialize range filters after data is loaded
        setTimeout(() => this.initializeRangeFilters(), 0);
      } catch (error) {
        console.error('Failed to load filters:', error);
        this.filterData.set({});
      }
    });
  }

  /**
   * The dropdowns are as many columns as fit at 22rem or wider (the stylesheet). If a trait's value
   * would be cut off in its open dropdown (or its name run into the arrow) at that width, one column
   * fewer, so they're wider; if it still doesn't fit, so be it. Checked again when the panel's width
   * or the traits change.
   */
  private fitColumns(): void {
    const grid = this.host.nativeElement.querySelector<HTMLElement>('.filters-section');
    if (!grid) return;
    grid.style.gridTemplateColumns = '';
    const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').filter(Boolean).length;
    if (columns > 1 && (this.valuesOverflow(grid) || this.labelsOverflow(grid))) {
      grid.style.gridTemplateColumns = `repeat(${columns - 1}, minmax(0, 1fr))`;
    }
  }

  /**
   * Whether any trait value is wider than an open dropdown's option has room for: the dropdown's
   * width less the option's padding, checkbox, gap, the menu's borders and scrollbar (the option
   * text: the site's font, 1.4rem, semibold; see _ng-select.scss)
   */
  private valuesOverflow(grid: HTMLElement): boolean {
    const select = grid.querySelector<HTMLElement>('.ng-select');
    if (!select) return false;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    const room = select.getBoundingClientRect().width - (20 + .95 * rem + .8 * rem + 4 + 15);
    const context = document.createElement('canvas').getContext('2d');
    if (!context) return false;
    context.font = `600 ${1.4 * rem}px ${getComputedStyle(select).fontFamily}`;
    return Object.entries(this.filterData())
      .filter(([key]) => !this.isNumericFilter(key))
      .some(([, values]) => (values as (string | number)[]).some((value) => context.measureText(String(value)).width > room));
  }

  /** Whether any dropdown's label runs into its arrow */
  private labelsOverflow(grid: HTMLElement): boolean {
    const range = document.createRange();
    return [...grid.querySelectorAll('.ng-select')].some((select) => {
      const label = select.querySelector('.ng-placeholder, .ng-value-label');
      const arrow = select.querySelector('.ng-arrow-wrapper');
      if (!label || !arrow || !label.textContent?.trim()) return false;
      range.selectNodeContents(label);
      return range.getBoundingClientRect().right > arrow.getBoundingClientRect().left;
    });
  }

  ngOnDestroy(): void {
    this.fitObserver?.disconnect();
    // Clean up subscriptions to prevent memory leaks
    this.rangeChangeSubscription?.unsubscribe();
    this.rangeChangeSubject.complete();
  }

  selectFilter($event: any): void {
    const filters = { ...this.activeTraitFilters };
    // The page's sort stays in the URL with them
    const sortParam = this.marketSortSvc.currentParam();
    let urlParams = sortParam ? new HttpParams().set(SORT_PARAM, sortParam) : new HttpParams();
    Object.keys(filters).forEach((key) => {
      const value = filters[key];

      if (value === null || value === undefined || (Array.isArray(value) && !value.length)) {
        delete filters[key];
        return;
      }

      if (Array.isArray(value)) {
        value.forEach((item) => {
          urlParams = urlParams.append(key, item);
        });
        return;
      }

      if (value) urlParams = urlParams.append(key, value);
    });

    this.location.go(this.location.path().split('?')[0], urlParams.toString());
    this.store.dispatch(setActiveTraitFilters({ traitFilters: { ...filters } }));
  }

  hasActiveFilter(value: string | string[] | null | undefined): boolean {
    return Array.isArray(value) ? value.length > 0 : !!value;
  }

  private normalizeTraitFilters(filters: TraitFilter): TraitFilter {
    return Object.entries(filters).reduce((normalized, [key, value]) => {
      if (value === null) return normalized;

      if (Array.isArray(value)) {
        normalized[key] = value;
        return normalized;
      }

      normalized[key] = this.shouldUseMultiSelect(key, value) ? [value] : value;
      return normalized;
    }, {} as TraitFilter);
  }

  private shouldUseMultiSelect(key: string, value: string): boolean {
    if (key === 'trait_count') return false;
    return !this.isRangeFilterValue(value);
  }

  private isRangeFilterValue(value: string): boolean {
    return /^\d+-\d+$/.test(value);
  }

  // Check if a filter key contains all numeric values
  isNumericFilter(key: string): boolean {
    const values = this.filterData()[key];
    return values && values.length > 0 && values.every(value => typeof value === 'number');
  }

  // Initialize range filters for numeric attributes
  initializeRangeFilters(): void {
    const data = this.filterData();
    Object.keys(data).forEach(key => {
      if (this.isNumericFilter(key)) {
        const numericValues = data[key] as number[];
        const min = Math.min(...numericValues);
        const max = Math.max(...numericValues);

        // Check if there's an existing filter value from URL
        let selectedMin = min;
        let selectedMax = max;

        const existingFilter = this.activeTraitFilters[key];
        if (existingFilter && typeof existingFilter === 'string' && existingFilter.includes('-')) {
          const [minStr, maxStr] = existingFilter.split('-');
          const parsedMin = parseInt(minStr, 10);
          const parsedMax = parseInt(maxStr, 10);

          if (!isNaN(parsedMin) && !isNaN(parsedMax)) {
            selectedMin = Math.max(min, parsedMin);
            selectedMax = Math.min(max, parsedMax);
          }
        }

        this.rangeFilters[key] = {
          min,
          max,
          selectedMin,
          selectedMax
        };
      }
    });
  }

  // Get slider options for ngx-slider
  getSliderOptions(key: string): Options {
    const range = this.rangeFilters[key];
    if (!range) return {};

    return {
      floor: range.min,
      ceil: range.max,
      step: 1,
      noSwitching: true,
      animate: false,
      showTicks: false,
      showTicksValues: false,
      showSelectionBar: true,
      hideLimitLabels: true,
      hidePointerLabels: false,
      stepsArray: undefined,
      translate: (value: number): string => value.toString()
    };
  }

  // Handle slider changes from ngx-slider
  onSliderChange(key: string, changeContext: ChangeContext): void {
    if (this.rangeFilters[key] && changeContext.value !== undefined && changeContext.highValue !== undefined) {
      const range = this.rangeFilters[key];

      // Update the range values
      range.selectedMin = changeContext.value;
      range.selectedMax = changeContext.highValue;

      // Send to debounced subject for processing
      this.rangeChangeSubject.next({ key, type: 'min', value: changeContext.value });
    }
  }

  // Apply the actual range change (called after debounce)
  private applyRangeChange(key: string, type: 'min' | 'max', value: number): void {
    if (this.rangeFilters[key]) {
      const range = this.rangeFilters[key];

      // Update active filters with range
      const { selectedMin, selectedMax, min, max } = range;

      // Only set filter if range is not the full range
      if (selectedMin > min || selectedMax < max) {
        this.activeTraitFilters[key] = `${selectedMin}-${selectedMax}`;
      } else {
        delete this.activeTraitFilters[key];
      }

      this.selectFilter(null);
    }
  }

  // Toggle individual numeric filter dropdown
  // Opening one closes the others, as the attribute dropdowns do
  toggleNumericFilter(key: string): void {
    this.numericDropdownStates = this.numericDropdownStates[key] ? {} : { [key]: true };
  }

  // Check if a specific numeric filter dropdown is open
  isNumericDropdownOpen(key: string): boolean {
    return !!this.numericDropdownStates[key];
  }

  // Check if a specific numeric filter is active
  isNumericFilterActive(key: string): boolean {
    const range = this.rangeFilters[key];
    return range && (range.selectedMin > range.min || range.selectedMax < range.max);
  }

  removeNumericFilter(key: string): void {
    delete this.activeTraitFilters[key];

    // Reset the range filter values to full range
    if (this.rangeFilters[key]) {
      const range = this.rangeFilters[key];
      range.selectedMin = range.min;
      range.selectedMax = range.max;
    }

    this.selectFilter(null);
  }

  // Close all numeric filter dropdowns
  closeAllNumericDropdowns(): void {
    this.numericDropdownStates = {};
  }

  clearFilters() {
    const activeParams = this.route.snapshot.queryParams;
    const sortParam = this.marketSortSvc.currentParam();
    const newParams = {
      ...(activeParams.address ? { address: activeParams.address } : {}),
      ...(sortParam ? { [SORT_PARAM]: sortParam } : {}),
    };

    // Reset range filters
    Object.keys(this.rangeFilters).forEach(key => {
      const range = this.rangeFilters[key];
      range.selectedMin = range.min;
      range.selectedMax = range.max;
    });

    // Close all numeric filter dropdowns
    this.closeAllNumericDropdowns();

    this.router.navigate([], { queryParams: newParams });
  }
}
