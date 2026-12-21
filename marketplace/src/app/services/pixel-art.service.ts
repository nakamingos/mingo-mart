import { Injectable } from '@angular/core';

import tinycolor from 'tinycolor2';
import * as UPNG from 'upng-js';

import { ColorService } from './color.service';

@Injectable({
  providedIn: 'root'
})
export class PixelArtService {

  constructor(private colorSvc: ColorService) {}

  /**
   * Converts a decoded PNG to RGBA. Only includes the first frame.
   *
   * Every fully transparent pixel becomes #00000000, which isn't drawn. Some have other colors, like
   * the data hidden in some Misprint Mingos, and would be drawn as solid.
   *
   * A grayscale PNG (color type 0) can make one shade transparent. UPNG ignores it if it's 0
   * (black), because it checks whether the value is truthy, so those pixels would be solid black.
   */
  private toRgba(png: any): Uint8Array {
    const rgba = new Uint8Array(UPNG.toRGBA8(png)[0]);

    const isBlackTransparent = png.ctype === 0 && png.tabs.tRNS === 0;

    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] === 0 || (isBlackTransparent && rgba[i] === 0)) rgba.fill(0, i, i + 4);
    }

    return rgba;
  }

  stripColorsToPngDataUri(buffer: ArrayBuffer, slug: string): string {
    const png = UPNG.decode(buffer);
    const { width, height } = png;
    const rgbaData = this.toRgba(png);
    const outputData = new Uint8Array(rgbaData.length);
    const allFills: string[] = [];
    // This used to collect left-edge/background fills, but transparent splash assets
    // should not need automatic background removal.
    // const backgroundFills: string[] = [];
    const backgroundFills: string[] = [];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const fill = this.rgbaDataToFill(rgbaData, index);
        if (fill === '#00000000') continue;

        allFills.push(fill);
        // if (x === 0) backgroundFills.push(fill);
      }
    }

    const filters = this.getStripFilters(backgroundFills, allFills, slug);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const index = (y * width + x) * 4;
        const fill = this.rgbaDataToFill(rgbaData, index);

        if (fill === '#00000000' || filters.includes(fill)) {
          outputData[index] = 0;
          outputData[index + 1] = 0;
          outputData[index + 2] = 0;
          outputData[index + 3] = 0;
          continue;
        }

        if (fill === '#000000ff') {
          outputData[index] = 0;
          outputData[index + 1] = 0;
          outputData[index + 2] = 0;
          outputData[index + 3] = 255;
          continue;
        }

        const brightness = tinycolor(fill).getBrightness();
        const alpha = 1 - (brightness / 255);
        outputData[index] = 0;
        outputData[index + 1] = 0;
        outputData[index + 2] = 0;
        outputData[index + 3] = Math.round(alpha * 255);
      }
    }

    const strippedPng = UPNG.encode([outputData.buffer], width, height, 0);
    return `data:image/png;base64,${this.arrayBufferToBase64(strippedPng)}`;
  }

  private rgbaDataToFill(rgbaData: Uint8Array, index: number): string {
    const r = rgbaData[index];
    const g = rgbaData[index + 1];
    const b = rgbaData[index + 2];
    const a = rgbaData[index + 3];
    return `#${this.colorSvc.rgbaToHex(r, g, b, a)}`;
  }

  private getStripFilters(backgroundFills: string[], allFills: string[], slug: string): string[] {
    let removable: string[] = [];
    if (slug === 'unpunks') {
      removable = [...new Set(allFills
        .filter((fill) => fill.startsWith('#c') || fill.startsWith('#bb') || fill.startsWith('#ba') || fill.startsWith('#bd') || fill.startsWith('#be') || fill.startsWith('#bc') || fill.startsWith('#bf')))];
    }

    return [
      ...new Set(backgroundFills),
      ...[
        // Phunks
        '#ffffffff', // White
        '#ead9d9ff', // Albino Skin Tone
        '#dbb180ff', // Light Skin Tone
        '#ae8b61ff', // Mid Skin Tone
        '#713f1dff', // Dark Skin Tone
        '#7da269ff', // Zombie Skin Tone
        '#352410ff', // Ape Skin Tone
        '#c8fbfbff', // Alien Skin Tone

        // Dystophunks
        '#dbb180ff', // Light Skin Tone
        '#ead9d9ff', // Pink
        '#73aa57ff', // Zombie Skin Tone
        '#cba68cff', // Skin Tone
        '#c3ff01ff', // Yellow/Green

        // Mingos
        '#79a4f9ff', // Mingos background
        '#78a4f9ff', // Mingos background
        '#78a4f8ff', // Mingos background
        '#79a5f8ff', // Mingos background
        '#78a5f9ff', // Mingos background
        '#78a5f8ff', // Mingos background
        '#79a4f8ff', // Mingos background
        '#79a5f9ff', // Mingos background
        '#648596ff', // Mingos background

        // Unpunks
        ...removable,
      ]
    ];
  }

  /**
   * Converts an ArrayBuffer to a base64 string
   * @param buffer ArrayBuffer to convert
   * @returns Base64 string
   */
  arrayBufferToBase64(buffer: ArrayBuffer): string {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }
}
