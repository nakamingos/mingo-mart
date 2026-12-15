import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Draft: collections as they're added to Mingo Mart (a banner, picture, name, then floor, listed
 * and 24h volume). Stand-in cards until then.
 */
@Component({
  selector: 'app-verified-cards',
  standalone: true,
  template: `
    @for (card of cards; track card) {
      <div class="card verified">
        <span class="banner"><span class="avatar"></span></span>
        <span class="body">
          <span class="title">Collection</span>
          <span class="pair">
            <span><span class="label">Floor</span><span class="value">—</span></span>
            <span><span class="label">Listed</span><span class="value">—</span></span>
            <span class="right"><span class="label">24H</span><span class="value">—</span></span>
          </span>
        </span>
      </div>
    }
  `,
  styleUrls: ['../cards.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class VerifiedCardsComponent {
  readonly cards = [1, 2, 3, 4, 5, 6, 7];
}
