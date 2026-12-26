import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { NgTemplateOutlet } from '@angular/common';

import { GridDisplay } from '@/models/view-types';
import { GridDisplayService, TABLES, gridDisplaysFor } from '@/services/grid-display.service';
import { MarketViewService } from '@/services/market-view.service';
import { TooltipDirective } from '@/directives/tooltip.directive';

/**
 * The market toolbar's layout, details and price buttons (icons: public/buttons, 7×7 BMPs). On
 * phones, two buttons that step through the choices instead.
 */
@Component({
  selector: 'app-grid-display-toggle',
  standalone: true,
  imports: [NgTemplateOutlet, TooltipDirective],
  templateUrl: './grid-display-toggle.component.html',
  styleUrls: ['./grid-display-toggle.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GridDisplayToggleComponent {

  /** The collection fits in one row: no large grid (see ONE_ROW_MAX) */
  readonly fewItems = input(false);

  /** Whose activity the button at the end switches to and back from; null for no button */
  readonly activityOf = input<'wallet' | 'collection' | null>(null);
  readonly activity = computed(() => !!this.activityOf() && this.marketView.activity());

  readonly allOptions: { display: GridDisplay; label: string; icon: string }[] = [
    { display: 'large-grid', label: 'Large grid', icon: 'grid_7px.svg' },
    { display: 'grid', label: 'Grid', icon: 'compact_grid_7px.svg' },
    { display: 'mosaic', label: 'Mosaic', icon: 'mosaic_7px.svg' },
    { display: 'table', label: 'Table', icon: 'table_7px.svg' },
    { display: 'compact-table', label: 'Compact table', icon: 'compact_table_7px.svg' },
  ];

  /** The activity is always a table */
  readonly options = computed(() => {
    const displays = this.activity() ? TABLES : gridDisplaysFor(this.fewItems());
    return this.allOptions.filter((option) => displays.includes(option.display));
  });

  /** The layout shown (the grid in place of the large grid when it isn't offered) */
  readonly display = computed(() => (
    this.activity() ? this.gridDisplay.activityDisplay() : this.gridDisplay.displayFor(this.fewItems())
  ));

  /** A table's shown, of the items or the activity: full width's icon is a wide table, not a wide grid */
  readonly tableShown = computed(() => TABLES.includes(this.display()));

  readonly currentOption = computed(() => this.optionFor(this.display()));
  readonly nextOption = computed(() => {
    const options = this.options();
    const index = options.findIndex((option) => option.display === this.display());
    return options[(index + 1) % options.length];
  });

  constructor(
    public gridDisplay: GridDisplayService,
    public marketView: MarketViewService,
  ) {}

  /** A layout's button: the items' layout, or the activity's own */
  pick(display: GridDisplay): void {
    if (this.activity()) this.gridDisplay.setActivityDisplay(display);
    else this.gridDisplay.setDisplay(display);
  }

  /** Phones' layout button: the next layout */
  cycle(): void {
    if (this.activity()) this.gridDisplay.setActivityDisplay(this.nextOption().display);
    else this.gridDisplay.cycleDisplay(this.fewItems());
  }

  private optionFor(display: GridDisplay) {
    return this.allOptions.find((option) => option.display === display) ?? this.allOptions[1];
  }
}
