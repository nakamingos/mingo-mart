import { Location } from '@angular/common';
import { Component, ElementRef, ViewChild, effect, input, signal, untracked, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { RouterModule } from '@angular/router';

import { DataService } from '@/services/data.service';
import { upscaleGif } from '@/utils/gif-upscale';
import { EthscriptionService } from '@/services/ethscription.service';
import { ImageService } from '@/services/image.service';

import { MarketItem } from '@/models/db';

import { filter, tap } from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';

@Component({
  standalone: true,
  imports: [
    ReactiveFormsModule,
    RouterModule
],
  selector: 'app-breadcrumbs',
  templateUrl: './breadcrumbs.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./breadcrumbs.component.scss']
})
export class BreadcrumbsComponent {

  item = input<MarketItem | null>();

  @ViewChild('pfp') pfp!: ElementRef;

  ctx!: CanvasRenderingContext2D | null;
  width: number = 400;
  height: number = 400;
  scale: number = 2;
  transparentCheck = new FormControl(false);

  pfpOptionsActive = signal(false);
  downloadEnabled = signal(false);
  customizeEnabled = signal(true);

  /**
   * The painted PFP as a PNG, made as soon as it's painted, so Save starts the download straight
   * from the tap (some phone browsers block downloads started after waiting).
   */
  private pfpFile: File | null = null;
  /** Ignores a slower earlier paint that finishes after a newer one */
  private paintId = 0;

  constructor(
    private ethscriptionSvc: EthscriptionService,
    private imageSvc: ImageService,
    public location: Location,
    public dataSvc: DataService
  ) {
    effect(() => {
      if (!this.item()) return;
      const item = this.item()!;

      untracked(() => {
        this.checkTransparent(item);
        this.paintCanvas(item);
      });
    });

    this.transparentCheck.valueChanges.pipe(
      filter(() => !!this.item()),
      tap(() => this.paintCanvas(this.item()!)),
      takeUntilDestroyed()
    ).subscribe();
  }

  async paintCanvas(
    item: MarketItem,
  ): Promise<void> {
    if (!item) return;

    // Disable download while painting
    this.downloadEnabled.set(false);
    this.pfpFile = null;
    const paintId = ++this.paintId;

    try {
      const transparent = this.transparentCheck.value;
      const canvas = this.pfp.nativeElement as HTMLCanvasElement;
      const hasBackgrounds = item?.collection?.hasBackgrounds;

      // The item image
      const decoded = await this.ethscriptionSvc.fetchImage(item, !!(transparent && hasBackgrounds));
      const dataUrl = decoded?.data;
      const image = await this.createImage(dataUrl);

      // A newer paint (the transparent toggle, or another item) has started
      if (!image || paintId !== this.paintId) return;

      // Every PFP downloads at 400×400, the size X shows them at. A picture that isn't square is
      // fitted in, centred, and the rest of the square is left clear.
      const width = this.width;
      const height = this.height;
      const fit = this.fitIn(image.naturalWidth, image.naturalHeight);
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = width / this.scale + 'px';
      canvas.style.height = height / this.scale + 'px';

      // Get fresh context
      this.ctx = canvas.getContext('2d');
      if (!this.ctx) return;

      // Clear canvas and set rendering options
      this.ctx.clearRect(0, 0, width, height);
      this.ctx.imageSmoothingEnabled = false;

      // If not transparent, fill with background color first (square pictures only: one that
      // isn't square is always on clear pixels)
      const square = image.naturalWidth === image.naturalHeight;
      if (!transparent && item.isSupported && square) {
        this.ctx.fillStyle = '#FF008C';
        this.ctx.fillRect(fit.left, fit.top, fit.width, fit.height);
      }

      this.ctx.drawImage(image, fit.left, fit.top, fit.width, fit.height);

      // A GIF downloads as a GIF (animated; its _transparent version when Transparent is checked),
      // resized and fitted like the PNG, with the same pixels; the canvas is only its preview. A GIF
      // the resizer can't read downloads as it is.
      if (decoded?.mimeType === 'image/gif' && dataUrl) {
        const original = new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
        if (paintId !== this.paintId) return;
        let gif: Uint8Array<ArrayBuffer> = original;
        try {
          gif = upscaleGif(original, fit.width, fit.height, { width, height, left: fit.left, top: fit.top }) as Uint8Array<ArrayBuffer>;
        } catch (error) {
          console.warn('Could not resize the GIF; downloading it as it is', error);
        }
        this.pfpFile = new File([gif], this.fileName(item, 'gif'), { type: 'image/gif' });
        this.downloadEnabled.set(true);
        return;
      }

      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob || paintId !== this.paintId) return;
      this.pfpFile = new File([blob], this.fileName(item), { type: 'image/png' });

      // Enable download after painting is complete
      this.downloadEnabled.set(true);
    } catch (error) {
      console.error('Error painting canvas:', error);
      // Keep download disabled on error
      this.downloadEnabled.set(false);
    }
  }

  /**
   * Transparent can only be ticked when there's something to take away: the pink background of
   * our collections' square pictures, or, in collections whose images have their own backgrounds, a _transparent
   * version uploaded beside the image. Off until that's known.
   */
  private async checkTransparent(item: MarketItem): Promise<void> {
    // Every item starts unticked
    this.transparentCheck.setValue(false, { emitEvent: false });
    this.customizeEnabled.set(false);
    this.transparentCheck.disable({ emitEvent: false });

    let available = false;
    if (item.isSupported && !item.collection?.hasBackgrounds && item.sha) {
      // Only square pictures: a picture that isn't square is always downloaded on clear pixels
      try {
        const bitmap = await createImageBitmap(new Blob([await this.imageSvc.fetchSupportedImageBySha(item.sha)]));
        available = bitmap.width === bitmap.height;
        bitmap.close();
      } catch {
        available = false;
      }
    } else if (item.isSupported && item.sha) {
      try {
        // Kept in the browser's cache, so ticking Transparent paints it straight away
        await this.imageSvc.fetchSupportedImageBySha(`${item.sha}_transparent`);
        available = true;
      } catch {
        available = false;
      }
    }

    // Another item has loaded since
    if (this.item()?.hashId !== item.hashId) return;

    this.customizeEnabled.set(available);
    if (available) this.transparentCheck.enable({ emitEvent: false });
  }

  /** Where a picture goes in the download: as big as fits, centred, in whole pixels */
  private fitIn(sourceWidth: number, sourceHeight: number): { left: number; top: number; width: number; height: number } {
    const scale = Math.min(this.width / sourceWidth, this.height / sourceHeight);
    const width = Math.max(1, Math.round(sourceWidth * scale));
    const height = Math.max(1, Math.round(sourceHeight * scale));
    return { left: Math.floor((this.width - width) / 2), top: Math.floor((this.height - height) / 2), width, height };
  }

  async createImage(dataUrl: string | undefined): Promise<HTMLImageElement | undefined> {
    if (!dataUrl) return;
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        resolve(img);
      };
      img.onerror = err => {
        reject(err);
      };
      img.src = dataUrl;
    });
  }

  private fileName(item: MarketItem, extension = 'png'): string {
    const name = (item.collection?.singleName || item.collection?.name || 'item').trim().replace(/\s+/g, '-');
    return `${name}#${item.tokenId}${this.transparentCheck.value ? '_transparent' : ''}.${extension}`;
  }

  /**
   * Downloads the PFP as a PNG file, on phones too: they won't save the image's data: URL, but
   * they do ask to download a file.
   */
  downloadCanvas(): void {
    const file = this.pfpFile;
    if (!file) return;

    this.downloadFile(file);
    this.pfpOptionsActive.set(false);
  }

  private downloadFile(file: File): void {
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Give the browser time to start the download before the file goes away
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  togglePfpOptions(): void {
    this.pfpOptionsActive.update(active => !active);
  }

  clearCanvas(): void {
    this.ctx?.clearRect(0, 0, this.width, this.height);
  }
}
