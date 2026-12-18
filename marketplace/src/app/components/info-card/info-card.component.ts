import { ChangeDetectionStrategy, Component, input, output, signal } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';

/**
 * The card a collection's or a wallet's info button opens, styled like the auction cards. A
 * collection's: its picture beside its name and links, then its description. A wallet's: its
 * banner, then its name and links on a line, then its bio. The links are projected (the parent's
 * link icons). Placed by the parent's .links row, over the icons it repeats.
 */
@Component({
  selector: 'app-info-card',
  standalone: true,
  imports: [NgTemplateOutlet],
  templateUrl: './info-card.component.html',
  styleUrls: ['./info-card.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: 'dialog',
    '[attr.aria-label]': '"About " + title()',
    '(click)': '$event.stopPropagation()',
  },
})
export class InfoCardComponent {

  title = input.required<string>();
  /** A picture beside the name (a collection's) */
  image = input<string | null | undefined>(null);
  imageBackground = input<string | null | undefined>(null);
  /** A banner across the top instead (a wallet's) */
  banner = input<string | null | undefined>(null);
  description = input<string | null | undefined>(null);
  /** Always drawn in blocks (collections' pictures are pixel art) */
  pixelArt = input(false);

  closed = output<void>();

  /** Small pixel art is drawn in blocks, not blurred; photos as they are */
  pixelated = signal(false);
  bannerPixelated = signal(false);
  /** A banner that won't load isn't shown */
  bannerFailed = signal(false);

  onImageLoad(img: HTMLImageElement): void {
    this.pixelated.set(isSmallPixelArt(img));
  }

  onBannerLoad(img: HTMLImageElement): void {
    this.bannerPixelated.set(isSmallPixelArt(img));
  }
}

/** Shown at twice its size or more: pixel art, drawn in blocks */
function isSmallPixelArt(img: HTMLImageElement): boolean {
  return img.naturalWidth > 0 && img.naturalWidth * 2 <= img.clientWidth * devicePixelRatio;
}
