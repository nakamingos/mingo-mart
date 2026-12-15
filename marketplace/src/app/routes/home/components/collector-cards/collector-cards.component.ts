import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Draft: new collectors, once wallets have profiles (a banner, picture, name, handle and badges).
 * Stand-in cards until then.
 */
@Component({
  selector: 'app-collector-cards',
  standalone: true,
  template: `
    @for (card of cards; track card) {
      <div class="card collector">
        <span class="banner"><span class="avatar"></span></span>
        <span class="body">
          <span class="title">Collector</span>
          <span class="subtitle">&#64;handle</span>
          <span class="badges"><span></span><span></span></span>
        </span>
      </div>
    }
  `,
  styleUrls: ['../cards.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CollectorCardsComponent {
  readonly cards = [1, 2, 3, 4, 5, 6, 7, 8];
}
