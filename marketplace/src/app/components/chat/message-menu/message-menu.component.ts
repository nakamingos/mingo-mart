import { ChangeDetectionStrategy, Component, computed, ElementRef, HostListener, input, output, signal, viewChild } from '@angular/core';

import { NormalizedMessage } from '@/models/chat';

interface EmojiCategory {
  name: string;
  /** Each emoji and the words that find it */
  emoji: [string, string][];
}

export const QUICK_EMOJI = ['😂', '👍', '❤️', '🔥', '👏', '👀'];

const MAX_FOUND = 200;

/** Fetched once, when the full picker is first opened (32 KB) */
let list: Promise<EmojiCategory[]> | undefined;

/** What can be done with a message: react to it, reply, copy its text, save its picture */
@Component({
  selector: 'app-message-menu',
  standalone: true,
  templateUrl: './message-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './message-menu.component.scss'
})
export class MessageMenuComponent {

  message = input.required<NormalizedMessage>();
  /** Your inbox, for the reactions that are yours */
  inboxId = input.required<string | undefined>();

  react = output<string>();
  reply = output<void>();
  save = output<void>();
  closed = output<void>();

  quick = QUICK_EMOJI;

  picking = signal(false);
  categories = signal<EmojiCategory[] | null>(null);
  failed = signal(false);
  category = signal(0);
  search = signal('');

  searchInput = viewChild<ElementRef<HTMLInputElement>>('searchInput');
  grid = viewChild<ElementRef<HTMLElement>>('grid');

  shown = computed(() => {
    const categories = this.categories() ?? [];
    const words = this.search().toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return categories[this.category()]?.emoji ?? [];
    return categories
      .flatMap(({ emoji }) => emoji)
      .filter(([, names]) => words.every((word) => ` ${names}`.includes(` ${word}`)))
      .slice(0, MAX_FOUND);
  });

  mine = computed(() => new Set(this.message().reactions
    .filter(({ inboxIds }) => inboxIds.includes(this.inboxId() ?? ''))
    .map(({ emoji }) => emoji)));

  /**
   * It can open under a finger still holding the message: letting go isn't a tap on it. Only a press
   * that started here counts (or the keyboard's, which has no detail).
   */
  private pressed = false;

  constructor(el: ElementRef<HTMLElement>) {
    el.nativeElement.addEventListener('pointerdown', () => this.pressed = true, true);
    el.nativeElement.addEventListener('click', (event) => {
      if (this.pressed || !event.detail) return;
      event.stopPropagation();
      event.preventDefault();
    }, true);
  }

  @HostListener('document:keydown.escape')
  close(): void {
    this.closed.emit();
  }

  async openPicker(): Promise<void> {
    this.picking.set(true);
    this.failed.set(false);
    try {
      list ??= fetch('/emoji.json').then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        return (await response.json()).categories;
      });
      this.categories.set(await list);
      // (Not on touch screens: the keyboard would cover it)
      if (matchMedia('(hover: hover)').matches) setTimeout(() => this.searchInput()?.nativeElement.focus());
    } catch (error) {
      console.warn('Could not load the emoji', error);
      list = undefined;
      this.failed.set(true);
    }
  }

  setCategory(index: number): void {
    this.search.set('');
    this.category.set(index);
    this.grid()?.nativeElement.scrollTo(0, 0);
  }

  async copy(): Promise<void> {
    await navigator.clipboard.writeText(this.message().content).catch((error) => console.warn('Could not copy', error));
    this.close();
  }
}
