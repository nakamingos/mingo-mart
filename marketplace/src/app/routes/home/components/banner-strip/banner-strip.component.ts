import { AfterViewInit, ChangeDetectionStrategy, Component, ElementRef, OnDestroy, ViewChild, input } from '@angular/core';
import { RouterModule } from '@angular/router';

import { Collection } from '@/models/data.state';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { COLLECTION_BANNERS } from '@/constants/collection-banners';
import { formatEth } from '@/utils/format-numbers';

import type { HomeRow } from '../../home.component';

/** How long each stop lasts */
const STEP_MS = 3000;
/** How long the strip waits after someone scrolls it themselves before moving again */
const IDLE_MS = 8000;

/**
 * The row of collection tiles across the top of the home page, in the collection dropdown's
 * order. It moves on by itself, a tile at a time with a pause at each, and goes quickly back to
 * the start after the last. It stops while the pointer or focus is on it, and for a while after
 * someone scrolls it (sideways wheel, arrow keys once clicked, dragging on touch screens).
 */
@Component({
  selector: 'app-banner-strip',
  standalone: true,
  imports: [RouterModule],
  templateUrl: './banner-strip.component.html',
  styleUrls: ['./banner-strip.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BannerStripComponent implements AfterViewInit, OnDestroy {

  rows = input<HomeRow[]>([]);

  @ViewChild('strip') strip?: ElementRef<HTMLElement>;

  private timer?: ReturnType<typeof setInterval>;
  private hovered = false;
  private focused = false;
  private lastInteraction = 0;

  eth = formatEth;

  imageBackgroundColor(defaultBackground?: string | null): string | null {
    return normalizeDefaultBackground(defaultBackground);
  }

  /** The collection's banner behind the tile, or its picture if the site doesn't have its banner */
  backdrop(collection: Collection): string | undefined {
    return COLLECTION_BANNERS[collection.slug] ?? collection.image;
  }

  /**
   * Gives a loaded banner its shape, so it shows whole. One of only a few pixels (a placeholder,
   * like Darknezz's single pixel) is stretched over the tile instead.
   */
  fitBackdrop(event: Event): void {
    const image = event.target as HTMLImageElement;
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) return;
    image.style.setProperty('--ratio', String(width / height));
    image.classList.toggle('stretch', width < 8 || height < 8);
  }

  ngAfterViewInit(): void {
    if (typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    this.timer = setInterval(() => this.step(), STEP_MS);
  }

  ngOnDestroy(): void {
    clearInterval(this.timer);
  }

  setHovered(hovered: boolean): void {
    this.hovered = hovered;
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
  }

  /** Someone scrolled the strip themselves */
  interacted(): void {
    this.lastInteraction = Date.now();
  }

  /** The next stop: the next tile's left edge, or back to the start after the last */
  private step(): void {
    const strip = this.strip?.nativeElement;
    if (!strip || document.hidden) return;
    if (this.hovered || this.focused || Date.now() - this.lastInteraction < IDLE_MS) return;
    if (strip.scrollWidth <= strip.clientWidth + 1) return;

    if (strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 2) {
      strip.scrollTo({ left: 0, behavior: 'smooth' });
      return;
    }

    const tiles = Array.from(strip.querySelectorAll<HTMLElement>('.tile'));
    const next = tiles.find((tile) => tile.offsetLeft > strip.scrollLeft + 2);
    if (next) strip.scrollTo({ left: next.offsetLeft, behavior: 'smooth' });
  }
}
