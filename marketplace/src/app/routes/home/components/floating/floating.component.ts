import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, input, viewChild } from '@angular/core';

import { PopupAnchor, placeAbove } from '@/utils/popup-position';

/**
 * Floats its content over the page, centered above its anchor (a point or an element), or below
 * it if there isn't room above under the site's header. It's placed once it's drawn, when its
 * size is known, and hidden until then. The pointer passes through it.
 *
 * It's moved with a transform on its own layer, so following the pointer doesn't repaint what's
 * under it (repainting zoomed pixel art on every move made it shimmer). The layer is put on whole
 * screen pixels: between them (at 170%, a CSS pixel is 1.7 of them) the graphics card blends its
 * edges with what's underneath, a thin coloured outline.
 */
@Component({
  selector: 'app-floating',
  standalone: true,
  template: `<div #box class="floating"><ng-content /></div>`,
  styles: [`
    :host { display: contents; }

    .floating {
      position: fixed;
      top: 0;
      left: 0;
      z-index: 100; /* under the site's header */
      visibility: hidden;
      pointer-events: none;
      will-change: transform;
    }
  `],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FloatingComponent {

  anchor = input.required<PopupAnchor>();
  /** Between the box and its anchor (px) */
  gap = input(8);

  private box = viewChild.required<ElementRef<HTMLElement>>('box');

  constructor() {
    afterRenderEffect({
      earlyRead: () => {
        const box = this.box().nativeElement;
        return placeAbove({ width: box.offsetWidth, height: box.offsetHeight }, this.anchor(), this.gap());
      },
      write: (place) => {
        const box = this.box().nativeElement;
        const { left, top } = place();
        const scale = window.devicePixelRatio || 1;
        const snap = (value: number) => Math.round(value * scale) / scale;
        box.style.transform = `translate(${snap(left)}px, ${snap(top)}px)`;
        box.style.visibility = 'visible';
      },
    });
  }
}
