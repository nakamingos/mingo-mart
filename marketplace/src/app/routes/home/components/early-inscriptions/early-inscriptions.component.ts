import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Draft: early inscriptions, grouped by ethscription number (under 100, 1,000, 10,000, 100,000),
 * each bar as long as its group on a log scale. Mingo Mart only indexes its collections, so there's
 * nothing to show yet.
 */
@Component({
  selector: 'app-early-inscriptions',
  standalone: true,
  templateUrl: './early-inscriptions.component.html',
  styleUrls: ['./early-inscriptions.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EarlyInscriptionsComponent {
  /** Widths as in the template (14%, 42%, 71%, 100% of the row) */
  readonly groups = [
    { badge: '100', name: 'sub100', size: '100', width: 14 },
    { badge: '1k', name: 'sub1k', size: '1,000', width: 42 },
    { badge: '10k', name: 'sub10k', size: '10,000', width: 71 },
    { badge: '100k', name: 'sub100k', size: '100,000', width: 100 },
  ];
  readonly axis = ['100', '1,000', '10,000', '100,000'];
}
