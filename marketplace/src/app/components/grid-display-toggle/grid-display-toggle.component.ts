import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { GridDisplay } from '@/models/view-types';
import { GridDisplayService, gridDisplaysFor } from '@/services/grid-display.service';
import { TooltipDirective } from '@/directives/tooltip.directive';

/**
 * The market toolbar's layout, details and price buttons (icons: public/buttons, 7×7 BMPs). On
 * phones, two buttons that step through the choices instead.
 */
@Component({
  selector: 'app-grid-display-toggle',
  standalone: true,
  imports: [TooltipDirective],
  templateUrl: './grid-display-toggle.component.html',
  styleUrls: ['./grid-display-toggle.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class GridDisplayToggleComponent {

  /** The collection fits in one row: no large grid (see ONE_ROW_MAX) */
  readonly fewItems = input(false);

  readonly allOptions: { display: GridDisplay; label: string; icon: string }[] = [
    { display: 'large-grid', label: 'Large grid', icon: 'grid_7px.bmp' },
    { display: 'grid', label: 'Grid', icon: 'compact_grid_7px.bmp' },
    { display: 'mosaic', label: 'Mosaic', icon: 'mosaic_7px.bmp' },
    { display: 'table', label: 'Table', icon: 'table_7px.bmp' },
    { display: 'compact-table', label: 'Compact table', icon: 'compact_table_7px.bmp' },
  ];

  readonly tableNote = 'Tables always show details and prices';

  readonly options = computed(() => {
    const displays = gridDisplaysFor(this.fewItems());
    return this.allOptions.filter((option) => displays.includes(option.display));
  });

  /** The layout shown (the grid in place of the large grid when it isn't offered) */
  readonly display = computed(() => this.gridDisplay.displayFor(this.fewItems()));

  readonly currentOption = computed(() => this.optionFor(this.display()));
  readonly nextOption = computed(() => {
    const options = this.options();
    const index = options.findIndex((option) => option.display === this.display());
    return options[(index + 1) % options.length];
  });

  constructor(public gridDisplay: GridDisplayService) {}

  private optionFor(display: GridDisplay) {
    return this.allOptions.find((option) => option.display === display) ?? this.allOptions[1];
  }
}
