import { Component, DestroyRef, ElementRef, inject, input, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';

import { Store } from '@ngrx/store';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { combineLatest, distinctUntilChanged, from, map, Observable, of, shareReplay, startWith, switchMap, tap } from 'rxjs';

import { Collection } from '@/models/data.state';
import { SplashImage } from '@/models/image.model';
import { GlobalState } from '@/models/global-state';
import { MarketItem } from '@/models/db';

import { PixelArtService } from '@/services/pixel-art.service';
import { ImageService } from '@/services/image.service';
import { ImageFetchError } from '@/utils/image-retry';

import { selectIsMobile } from '@/state/app/app-state.selectors';
import { selectCollections } from '@/state/data/data-state.selectors';
import { CollectionInfoComponent } from '@/components/collection-info/collection-info.component';
import { bannerSlots, placeBannerImage, uniqueBannerPreviews } from './banner-images';

@Component({
  selector: 'app-splash',
  standalone: true,
  imports: [
    CommonModule,
    LazyImageModule,
    CollectionInfoComponent
  ],
  templateUrl: './splash.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./splash.component.scss'],
})
export class SplashComponent {

  isMobile$ = this.store.select(selectIsMobile);

  imagesWrapper = viewChild<ElementRef>('imagesWrapper');

  Array = Array;

  readonly IMAGE_LIMIT = 9;
  readonly MAX_PARALLEL_IMAGES = 5;
  readonly MAX_IMAGE_SIZE = 2000;

  /** The width of each image in the row, in pixels (--inscription-size). */
  readonly IMAGE_WIDTH = 320;
  /** Images with less than this much of them on the screen are hidden, but keep their place. */
  readonly MIN_VISIBLE = 0.1;
  /** On narrower screens, rows with an even number of images center one, as in the stylesheet. */
  readonly CENTER_ONE_BELOW = 640;

  readonly defaultImage = { src: '/loadingmingo.gif', type: 'loading' };
  readonly defaultImages: SplashImage[] = Array(this.IMAGE_LIMIT).fill(this.defaultImage);

  private hostElement: HTMLElement = inject(ElementRef).nativeElement;
  private width = signal<number>(document.documentElement.clientWidth);

  centerIndex = signal<number>(Math.floor(this.IMAGE_LIMIT / 2));

  collection = input<Collection | null>();
  collection$ = toObservable(this.collection);

  mintImage = input<string | null>();
  mintImage$ = toObservable(this.mintImage);

  auctionImage = input<string | null>();
  auctionImage$ = toObservable(this.auctionImage);

  /** The auctioned item shown in the center, so double-clicking it opens it */
  auctionHashId = input<string | null>();
  auctionHashId$ = toObservable(this.auctionHashId);

  centerImage = signal<string | null | undefined>(null);
  /** Whether the center image is the auctioned item (it scrolls with the auction card) */
  centerIsAuction = signal(false);

  /** Every collection by slug: a collection group's previews are from several */
  private collectionsBySlug = toSignal(this.store.select(selectCollections).pipe(
    map((collections) => new Map(collections.map((collection) => [collection.slug, collection]))),
  ), { initialValue: new Map<string, Collection>() });

  /** The collection's own images and whose they are, without any mint or auction image. */
  private banner: { slug?: string; images: SplashImage[] } = { images: [] };

  // Separate observable for base images that only reloads when the previews change, not on every
  // collection update. Emits as each image is ready.
  private baseImages$ = this.collection$.pipe(
    distinctUntilChanged((a, b) =>
      a?.slug === b?.slug
      && a?.previews === b?.previews
      && a?.hasTransparentImages === b?.hasTransparentImages
    ),
    switchMap((collection) => {
      // New previews for the same collection replace its images one by one. Another collection
      // starts from placeholders, so it never shows the previous one's images.
      const current = collection?.slug === this.banner.slug ? this.banner.images : [];
      this.banner = { slug: collection?.slug, images: current };

      const previews = uniqueBannerPreviews(collection?.previews ?? []);
      if (!collection || !previews?.length) return of(this.defaultImages);

      return this.loadBanner(collection, previews, current).pipe(
        tap((images) => this.banner.images = images)
      );
    }),
    shareReplay({ bufferSize: 1, refCount: true }) // Cache the result so it doesn't recompute unnecessarily
  );

  imageArray$ = combineLatest([
    this.collection$,
    this.baseImages$,
    this.mintImage$,
    this.auctionImage$,
    this.auctionHashId$,
  ]).pipe(
    switchMap(([collection, baseImages, mintImage, auctionImage, auctionHashId]) => {
      return this.isMobile$.pipe(
        switchMap((isMobile) => {

          this.centerIndex.set(this.centerIndexFor(baseImages.length, isMobile));
          const showMint = !!mintImage && !!collection?.isMinting;
          this.centerImage.set(showMint ? mintImage : auctionImage);
          this.centerIsAuction.set(!showMint && !!auctionImage);

          if (this.centerImage()) {
            return from(this.handleCenterImage(
              this.centerImage()!,
              baseImages,
              collection?.slug,
              this.centerIndex(),
              showMint ? undefined : (auctionHashId ?? undefined),
            ));
          }
          return of(baseImages);
        })
      )
    }),
    startWith(this.defaultImages)
  );

  constructor(
    private store: Store<GlobalState>,
    private pixelArtSvc: PixelArtService,
    private imageSvc: ImageService,
    private router: Router
  ) {
    const observer = new ResizeObserver(() => this.width.set(this.hostElement.clientWidth));
    observer.observe(this.hostElement);

    // The banner stays put while the page scrolls over it; the auctioned item moves up with the
    // page instead, so it travels with its auction card (see .scrolls-with-page). Browsers with
    // scroll-driven animations move it in step with the scroll themselves; others follow it here,
    // a frame behind.
    const followsScroll = !CSS.supports('animation-timeline', 'scroll()');
    const onScroll = () => this.hostElement.style.setProperty('--page-scroll', `${window.scrollY}px`);
    if (followsScroll) {
      onScroll();
      window.addEventListener('scroll', onScroll, { passive: true });
    }

    inject(DestroyRef).onDestroy(() => {
      observer.disconnect();
      window.removeEventListener('scroll', onScroll);
    });
  }

  /**
   * Which images to show: those with enough of them on the screen. If the whole row fits, that's
   * all of them.
   *
   * @param count - The number of images in the row
   */
  getShownImages(count: number): boolean[] {
    const width = this.width();
    if (count * this.IMAGE_WIDTH <= width) return Array(count).fill(true);

    const centersOne = count % 2 === 0 && width < this.CENTER_ONE_BELOW;
    const rowLeft = (width - count * this.IMAGE_WIDTH - (centersOne ? this.IMAGE_WIDTH : 0)) / 2;

    return Array.from({ length: count }, (_, index) => {
      const left = rowLeft + index * this.IMAGE_WIDTH;
      const visible = Math.min(left + this.IMAGE_WIDTH, width) - Math.max(left, 0);
      return visible >= this.IMAGE_WIDTH * this.MIN_VISIBLE;
    });
  }

  /**
   * Handles the center image for the splash component
   *
   * @param image - The image to place at the center
   * @param images - The current images array
   * @param slug - The slug of the collection
   * @param centerIndex - The index of the center image
   * @param hashId - The item the image shows, if any (an auction), so double-clicking opens it
   * @returns The updated images array
   */
  async handleCenterImage(
    image: string,
    images: SplashImage[],
    slug: string | undefined,
    centerIndex: number,
    hashId?: string,
  ): Promise<SplashImage[]> {
    if (!slug) return [...images];

    const imagesWrapper = this.imagesWrapper()?.nativeElement;
    if (!imagesWrapper) return [...images];

    const newImages = placeBannerImage(images, centerIndex, {
      src: image,
      type: 'mint' as const,
      hashId,
    }, this.defaultImage as SplashImage);

    // Process any blob images that might need conversion
    await this.processArrayBlobImages(newImages, slug, centerIndex);
    return newImages;
  }

  /**
   * Loads the banner's images, emitting the whole row each time one is ready. Unsubscribing
   * cancels the remaining requests and retries.
   *
   * @param collection - The collection the previews belong to
   * @param previews - Preview items to choose from. If one fails, the next unused one is tried.
   * @param current - Images to keep showing until their replacements are ready
   */
  private loadBanner(
    collection: Collection,
    previews: MarketItem[],
    current: SplashImage[]
  ): Observable<SplashImage[]> {
    return new Observable((subscriber) => {
      const controller = new AbortController();
      const { signal } = controller;

      // A collection with fewer previews than the limit gets a shorter row, centered by the wrapper
      const slotCount = Math.min(this.IMAGE_LIMIT, previews.length);
      let images = bannerSlots(current, slotCount, this.defaultImage as SplashImage);
      subscriber.next(images);

      let nextSlot = 0;
      let nextPreview = 0;

      const fillSlots = async (): Promise<void> => {
        while (nextSlot < slotCount) {
          const slot = nextSlot++;

          while (nextPreview < previews.length) {
            const image = await this.loadPreview(previews[nextPreview++], collection, signal);
            if (signal.aborted) return;
            if (!image) continue;

            images = placeBannerImage(images, slot, image, this.defaultImage as SplashImage);
            subscriber.next(images);
            break;
          }
        }
      };

      Promise.all(Array.from({ length: this.MAX_PARALLEL_IMAGES }, () => fillSlots())).then(() => {
        if (signal.aborted) return;
        subscriber.next(this.removePlaceholders(images));
        subscriber.complete();
      });

      return () => controller.abort();
    });
  }

  /**
   * Fetches a preview's image and strips its colors.
   *
   * @returns The image, or null if it couldn't be loaded or loading was cancelled
   */
  private async loadPreview(
    preview: MarketItem,
    collection: Collection,
    signal: AbortSignal
  ): Promise<SplashImage | null> {
    // A collection group's preview is processed as its own collection's
    if (collection.group) collection = this.collectionsBySlug().get(preview.slug) ?? collection;
    try {
      const fetched = await this.fetchPreviewImage(preview.sha, collection, signal);

      // Animated (a GIF, an animated PNG): the file itself, darkened onto the banner (.jpeg), so it
      // keeps moving, as on EtherPhunks; the grey treatment would keep only its first frame
      const format = imageFormat(fetched);
      if (format === 'gif' || format === 'apng') {
        return { src: await blobDataUri(fetched, format === 'gif' ? 'image/gif' : 'image/png'), type: 'jpeg', hashId: preview.hashId };
      }

      // JPEG and WebP become PNG for the grey treatment; anything else (a text ethscription's
      // text, say) is skipped
      const image = await toBannerPng(fetched);
      if (!image || signal.aborted) return null;

      let src: string;
      if (image.byteLength > this.MAX_IMAGE_SIZE) {
        src = this.pixelArtSvc.stripColorsToPngDataUri(image, collection.slug);
      } else {
        const pixels = await this.pixelArtSvc.processPixelArtImage(image);
        const svg = this.pixelArtSvc.convertToSvg(pixels);
        const stripped = this.pixelArtSvc.stripColors(svg, collection.slug);
        src = this.pixelArtSvc.convertToBase64(stripped);
      }

      return { src, type: 'gray', hashId: preview.hashId };
    } catch (error) {
      if (!signal.aborted) console.error(`Error processing image ${preview.sha}:`, error);
      return null;
    }
  }

  /**
   * Removes the placeholders of images that couldn't be loaded. If none could, a full row of
   * placeholders stays.
   */
  private removePlaceholders(images: SplashImage[]): SplashImage[] {
    const validImages = images.filter((image) => image.type !== 'loading');
    return validImages.length ? validImages : this.defaultImages;
  }

  /** The slot the mint or auction image takes: the middle of a short row. */
  private centerIndexFor(imageCount: number, isMobile: boolean): number {
    if (imageCount < this.IMAGE_LIMIT) return Math.floor(imageCount / 2);
    return isMobile ? Math.floor(this.IMAGE_LIMIT / 2) : Math.floor(this.IMAGE_LIMIT / 2) - 1;
  }

  private async fetchPreviewImage(
    sha: string,
    collection: Collection,
    signal: AbortSignal
  ): Promise<ArrayBuffer> {
    if (collection.hasTransparentImages === false) {
      return this.imageSvc.fetchSupportedImageBySha(sha, signal);
    }

    try {
      return await this.imageSvc.fetchSupportedImageBySha(`${sha}_transparent`, signal);
    } catch (error) {
      // Only a missing transparent version falls back. If storage is overloaded or the connection
      // failed, it probably exists, and the regular image's background would show in the banner.
      if (signal.aborted || (error instanceof ImageFetchError && error.isTemporary)) throw error;
      return this.imageSvc.fetchSupportedImageBySha(sha, signal);
    }
  }

  /**
   * Processes any blob images in the array
   *
   * @param images - The current images array
   * @param slug - The slug of the collection
   * @param centerIndex - The index of the center image
   * @returns The updated images array
   */
  private async processArrayBlobImages(
    images: SplashImage[],
    slug: string | undefined,
    centerIndex: number
  ): Promise<void> {
    if (!slug) return;

    // Process any blob images in the array
    for (let i = 0; i < images.length; i++) {
      if (images[i].src.startsWith('blob:') && i !== centerIndex) {
        try {
          const buffer = await fetch(images[i].src).then((res) => res.arrayBuffer());
          const pixelArtImage = await this.pixelArtSvc.processPixelArtImage(buffer);
          const svg = this.pixelArtSvc.convertToSvg(pixelArtImage);
          const newImage = this.pixelArtSvc.stripColors(svg, slug);
          images[i] = {
            ...images[i],
            src: this.pixelArtSvc.convertToBase64(newImage),
            type: 'gray' as const
          };
        } catch (error) {
          console.error(`Error processing blob image at index ${i}:`, error);
        }
      }
    }
  }

  openImage(image: SplashImage): void {
    if (!image.hashId) return;
    if (!window.matchMedia('(pointer: fine)').matches) return;

    this.router.navigate(['/', 'details', image.hashId]);
  }
}

/** What a file's first bytes say it is ('apng': an animated PNG, whose acTL chunk comes early) */
function imageFormat(buffer: ArrayBuffer): 'png' | 'apng' | 'jpeg' | 'webp' | 'gif' | 'svg' | null {
  const bytes = new Uint8Array(buffer.slice(0, 256));
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
    return new TextDecoder('latin1').decode(bytes).includes('acTL') ? 'apng' : 'png';
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) return 'jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'gif';
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP') return 'webp';
  if (/<svg[\s>]/i.test(new TextDecoder().decode(bytes))) return 'svg';
  return null;
}

/**
 * A preview's file ready for the banner's grey treatment (which reads PNG): PNG and SVG as they
 * are, JPEG and WebP redrawn as PNG by the browser, null for anything else (a text ethscription's
 * text). Animated files don't come here: they're shown as they are.
 */
async function blobDataUri(buffer: ArrayBuffer, type: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([buffer], { type }));
  });
}

async function toBannerPng(buffer: ArrayBuffer): Promise<ArrayBuffer | null> {
  const format = imageFormat(buffer);
  if (format === 'png' || format === 'svg') return buffer;
  if (format !== 'jpeg' && format !== 'webp') return null;

  try {
    const bitmap = await createImageBitmap(new Blob([buffer], { type: `image/${format}` }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
    bitmap.close();
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return png ? await png.arrayBuffer() : null;
  } catch {
    return null;
  }
}
