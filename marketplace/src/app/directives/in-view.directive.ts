import { Directive, ElementRef, Input, NgZone, OnChanges, OnDestroy, inject } from '@angular/core';

const callbacks = new WeakMap<Element, (element: HTMLElement) => void>();
let observer: IntersectionObserver | undefined;

/**
 * Calls a function each time the element comes into view; null doesn't watch it at all. Called
 * outside Angular, so scrolling items past doesn't have the whole site checked for changes: a
 * function that changes something runs that in the zone.
 */
@Directive({ selector: '[appInView]', standalone: true })
export class InViewDirective implements OnChanges, OnDestroy {
  @Input() appInView: ((element: HTMLElement) => void) | null = null;

  private element: HTMLElement = inject(ElementRef).nativeElement;
  private zone = inject(NgZone);

  ngOnChanges(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    if (!this.appInView) return this.stop();
    callbacks.set(this.element, this.appInView);
    this.zone.runOutsideAngular(() => {
      // One for every element
      observer ??= new IntersectionObserver((entries) => entries.forEach(({ target, isIntersecting }) => {
        if (isIntersecting) callbacks.get(target)?.(target as HTMLElement);
      }));
      observer.observe(this.element);
    });
  }

  ngOnDestroy(): void {
    this.stop();
  }

  private stop(): void {
    if (callbacks.delete(this.element)) observer?.unobserve(this.element);
  }
}
