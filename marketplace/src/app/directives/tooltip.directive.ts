import { Directive, ElementRef, OnDestroy, computed, effect, input, signal } from '@angular/core';

import tippy, { followCursor, Instance, Props } from 'tippy.js';

/**
 * A short label shown on hover in place of the browser's title tooltip, in the site's look (black,
 * pixel font; see the "tooltip" theme in _tippy.scss). Like a browser's: it waits about as long
 * before showing, appears just below and to the right of the pointer, and goes as soon as the
 * pointer leaves. Not on touch screens, which can't hover. Drawn over the page, so a scrolling or
 * clipped parent can't cut it off.
 *
 * `<a appTooltip="Discord">`. Empty text shows nothing. A component can set it from code with
 * setText(), e.g. as a host directive.
 */
@Directive({
  standalone: true,
  selector: '[appTooltip]',
})
export class TooltipDirective implements OnDestroy {

  appTooltip = input<string | null | undefined>();

  private fromCode = signal<string | null | undefined>(undefined);
  private text = computed(() => this.fromCode() ?? this.appTooltip() ?? '');

  private instance: Instance<Props>;

  constructor(el: ElementRef<HTMLElement>) {
    this.instance = tippy(el.nativeElement, {
      theme: 'tooltip',
      // Where the pointer was when it showed: its top left corner just under the cursor's tip
      followCursor: 'initial',
      placement: 'bottom-start',
      offset: [0, 20],
      // About what browsers wait before showing a title
      delay: [500, 0],
      duration: 0,
      arrow: false,
      touch: false,
      allowHTML: false,
      hideOnClick: true,
      appendTo: () => document.body,
      zIndex: 21474841,
      plugins: [followCursor],
    });

    effect(() => {
      const text = this.text();
      this.instance.setContent(text);
      if (text) this.instance.enable();
      else {
        this.instance.hide();
        this.instance.disable();
      }
    });
  }

  setText(text: string | null | undefined): void {
    this.fromCode.set(text ?? null);
  }

  ngOnDestroy(): void {
    this.instance.destroy();
  }
}
