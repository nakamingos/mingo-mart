import { Injectable, OnDestroy, signal } from '@angular/core';

import { DataService } from '@/services/data.service';
import { PopupAnchor } from '@/utils/popup-position';
import { canHover } from '@/utils/can-hover';

/** How long the pointer rests on a collection's name before its pop-up opens */
const DELAY_MS = 250;

/**
 * The home page's collection pop-up (one at a time), opened from collection names anywhere on
 * the page (the appCollectionPopup directive) and shown by the home page. Also counts each
 * collection's owners the first time its pop-up opens (from its stats, as on its page) and keeps
 * them while the page is open. Provided by the home page.
 */
@Injectable()
export class CollectionPopupService implements OnDestroy {

  /** The open pop-up: whose, and where it points (the pointer; it shows centered above it) */
  readonly open = signal<{ slug: string; anchor: PopupAnchor } | null>(null);
  /** Unique owners by collection. null: they couldn't be counted; missing: not asked for yet. */
  readonly owners = signal<Map<string, number | null>>(new Map());

  private timer?: ReturnType<typeof setTimeout>;
  private asked = new Set<string>();
  /** Where the pointer is, so the pop-up opens and stays above it */
  private pointer: PopupAnchor = { x: 0, top: 0, bottom: 0 };

  constructor(private dataSvc: DataService) {}

  ngOnDestroy(): void {
    clearTimeout(this.timer);
  }

  /** Opens `slug`'s pop-up above the pointer once it has rested on the name a moment */
  show(slug: string, event: MouseEvent): void {
    if (!canHover()) return;
    clearTimeout(this.timer);
    this.track(event);
    this.timer = setTimeout(() => {
      this.open.set({ slug, anchor: this.pointer });
      this.loadOwners(slug);
    }, DELAY_MS);
  }

  /** The open pop-up follows the pointer */
  move(event: MouseEvent): void {
    this.track(event);
    const open = this.open();
    if (open) this.open.set({ slug: open.slug, anchor: this.pointer });
  }

  hide(): void {
    clearTimeout(this.timer);
    this.open.set(null);
  }

  private track(event: MouseEvent): void {
    this.pointer = { x: event.clientX, top: event.clientY, bottom: event.clientY };
  }

  private loadOwners(slug: string): void {
    if (this.asked.has(slug)) return;
    this.asked.add(slug);
    this.dataSvc.fetchCollectionStats(slug).subscribe((stats) => {
      this.owners.update((owners) => new Map(owners).set(slug, stats ? stats.owners : null));
    });
  }
}
