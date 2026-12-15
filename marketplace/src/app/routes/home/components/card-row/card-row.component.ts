import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, ViewChild, input, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

/**
 * A home page section: its heading with ‹ › buttons (styled like the auction card's), then its
 * cards in a row that scrolls sideways, with a hidden scrollbar as in Recent Activity. The buttons
 * show only when the cards don't all fit (checked again as the window or the cards change).
 */
@Component({
  selector: 'app-card-row',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './card-row.component.html',
  styleUrls: ['./card-row.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CardRowComponent implements AfterViewInit, OnDestroy {

  heading = input('');
  /** A placeholder for something Mingo Mart doesn't have yet */
  draft = input(false);

  @ViewChild('cards') cards?: ElementRef<HTMLElement>;

  /** Whether there's more than fits, to scroll to */
  scrollable = signal(false);

  private resizeObserver?: ResizeObserver;
  private mutationObserver?: MutationObserver;

  ngAfterViewInit(): void {
    const row = this.cards?.nativeElement;
    if (!row) return;
    const check = () => this.scrollable.set(row.scrollWidth > row.clientWidth + 1);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(check);
      this.resizeObserver.observe(row);
    }
    // Cards come and go (an auction ends, a sale comes in)
    this.mutationObserver = new MutationObserver(check);
    this.mutationObserver.observe(row, { childList: true, subtree: true });
    check();
  }

  ngOnDestroy(): void {
    this.resizeObserver?.disconnect();
    this.mutationObserver?.disconnect();
  }

  /** A screenful back or on, ending at a card's edge */
  scroll(direction: 1 | -1): void {
    const row = this.cards?.nativeElement;
    if (!row) return;
    row.scrollBy({ left: direction * Math.max(row.clientWidth * .8, 200), behavior: 'smooth' });
  }
}
