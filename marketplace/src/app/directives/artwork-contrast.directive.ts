import { Directive, ElementRef, HostListener, Input, NgZone, OnChanges, OnDestroy, inject } from '@angular/core';

import { artworkBackingSize, checkArtworkContrast } from '@/utils/artwork-contrast';

/** Opt in only when the collection disables backgrounds. Lazy placeholders aren't analyzed. */
@Directive({ selector: 'img[appArtworkContrast]', standalone: true })
export class ArtworkContrastDirective implements OnChanges, OnDestroy {
  @Input() appArtworkContrast: string | null = null;

  private image: HTMLImageElement = inject(ElementRef).nativeElement;
  private zone = inject(NgZone);
  private observer?: ResizeObserver;
  private revision = 0;
  private checkedUrl?: string;

  ngOnChanges(): void {
    this.reset();
    if (this.image.complete && this.image.naturalWidth) this.onLoad();
  }

  @HostListener('load')
  onLoad(): void {
    const url = this.appArtworkContrast;
    if (!url || this.image.currentSrc !== new URL(url, document.baseURI).href || this.checkedUrl === url) return;
    this.checkedUrl = url;
    const revision = this.revision;
    this.zone.runOutsideAngular(async () => {
      const needsBacking = await checkArtworkContrast(url);
      if (revision !== this.revision || !needsBacking) return;
      this.image.classList.add('artwork-needs-backing');
      this.observer = new ResizeObserver(() => this.resizeBacking());
      this.observer.observe(this.image);
      this.resizeBacking();
    });
  }

  private resizeBacking(): void {
    this.image.style.setProperty('--artwork-backing-size', artworkBackingSize(
      this.image.clientWidth, this.image.clientHeight, this.image.naturalWidth / this.image.naturalHeight,
    ));
  }

  private reset(): void {
    this.revision++;
    this.checkedUrl = undefined;
    this.observer?.disconnect();
    this.image.classList.remove('artwork-needs-backing');
    this.image.style.removeProperty('--artwork-backing-size');
  }

  ngOnDestroy(): void {
    this.reset();
  }
}
