import { ChangeDetectionStrategy, Component, ElementRef, ViewChild, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

/**
 * A home page section: its heading with ‹ › buttons (styled like the auction card's), then its
 * cards in a row that scrolls sideways, with a hidden scrollbar as in Recent Activity.
 */
@Component({
  selector: 'app-card-row',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './card-row.component.html',
  styleUrls: ['./card-row.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CardRowComponent {

  heading = input('');
  /** A placeholder for something Mingo Mart doesn't have yet */
  draft = input(false);

  @ViewChild('cards') cards?: ElementRef<HTMLElement>;

  /** A screenful back or on, ending at a card's edge */
  scroll(direction: 1 | -1): void {
    const row = this.cards?.nativeElement;
    if (!row) return;
    row.scrollBy({ left: direction * Math.max(row.clientWidth * .8, 200), behavior: 'smooth' });
  }
}
