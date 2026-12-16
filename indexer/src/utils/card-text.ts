import type { CanvasRenderingContext2D } from 'canvas';

/**
 * Text ethscriptions on the share cards, written in place of an image. (The site shows them as
 * text: their stored file is the text itself.)
 */

/** The green the cards' text is written in */
export const CARD_TEXT_COLOR = '#00FF73';

/** Keep short words whole; long words may wrap after at least 14 Unicode characters. */
export function breakWord(ctx: CanvasRenderingContext2D, word: string, width: number): string[] {
  if (ctx.measureText(word).width <= width) return [word];
  const pieces: string[] = [];
  let piece = '';
  let characters = 0;
  for (const char of word) {
    if (characters >= 14 && ctx.measureText(piece + char).width > width) {
      pieces.push(piece);
      piece = '';
      characters = 0;
    }
    piece += char;
    characters++;
  }
  if (piece) pieces.push(piece);
  return pieces;
}

/**
 * Writes short text as large as fits in the box, centred, in the card's green (for text
 * ethscriptions, in place of art). Text too long to fit at a readable size is left out (false).
 */
export function drawCardText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number, height: number): boolean {
  const words = text.replace(/\s+/g, ' ').split(' ').filter(Boolean);
  if (!words.length) return false;

  for (const size of [160, 128, 96, 80, 64, 48, 40, 32]) {
    ctx.font = `400 ${size}px Pizzascript`;
    const lineHeight = Math.round(size * 1.1);
    const wrapped: string[] = [];
    const pieces = words.flatMap((w) => breakWord(ctx, w, width));
    // Shrink the font instead of breaking a word before its fourteenth character.
    if (pieces.some((word) => ctx.measureText(word).width > width)) continue;
    for (const word of pieces) {
      const current = wrapped[wrapped.length - 1];
      if (current !== undefined && ctx.measureText(`${current} ${word}`).width <= width) {
        wrapped[wrapped.length - 1] = `${current} ${word}`;
      } else {
        wrapped.push(word);
      }
    }
    if (wrapped.length * lineHeight > height) continue;

    ctx.fillStyle = CARD_TEXT_COLOR;
    const top = y + (height - wrapped.length * lineHeight) / 2;
    wrapped.forEach((line, i) => {
      ctx.fillText(line, x + (width - ctx.measureText(line).width) / 2, top + (i + 0.8) * lineHeight);
    });
    return true;
  }
  return false;
}
