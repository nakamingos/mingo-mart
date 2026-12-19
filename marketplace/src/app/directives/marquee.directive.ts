import { Directive, ElementRef, inject } from '@angular/core';

/** Scroll speed, in pixels a second */
const SPEED = 40;

/**
 * Desktop: text cut off with an ellipsis scrolls to its end and back while the mouse is over the
 * element (a marquee). Its value is a selector for the cut-off box inside the element ('' for the
 * element itself); the text in it goes in a <span class="marquee-text">, which slides by a
 * transform (scss/components/_marquee.scss: smooth, where animating text-indent was choppy, laid
 * out again each frame and on whole pixels). Phones have no hover, and reduced motion is respected.
 */
@Directive({
  standalone: true,
  selector: '[appMarquee]',
  host: {
    '(mouseenter)': 'start()',
    '(mouseleave)': 'stop()',
  },
})
export class MarqueeDirective {

  private element: HTMLElement = inject(ElementRef).nativeElement;
  private running: HTMLElement[] = [];

  /** A selector for the cut-off text inside the element; '' or none: the element itself */
  selector = '';

  constructor() {
    this.selector = this.element.getAttribute('appMarquee') ?? '';
  }

  start(): void {
    this.stop();
    if (!matchMedia('(hover: hover) and (pointer: fine) and (min-width: 801px)').matches) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const targets = this.selector ? [...this.element.querySelectorAll<HTMLElement>(this.selector)] : [this.element];
    for (const target of targets) {
      const distance = target.scrollWidth - target.clientWidth;
      if (distance < 2) continue;
      // Each way: the scroll plus a pause at either end (the keyframes' first and last 15%)
      target.style.setProperty('--marquee-distance', `-${distance}px`);
      target.style.setProperty('--marquee-duration', `${(distance / SPEED / .7).toFixed(2)}s`);
      target.classList.add('marquee');
      this.running.push(target);
    }
  }

  stop(): void {
    for (const target of this.running) {
      target.classList.remove('marquee');
      target.style.removeProperty('--marquee-distance');
      target.style.removeProperty('--marquee-duration');
    }
    this.running = [];
  }
}
