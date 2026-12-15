import type { CanvasRenderingContext2D } from 'canvas';

import { breakWord, drawCardText } from './card-text';

function context() {
  return {
    font: '',
    measureText(text: string) {
      const size = Number(this.font.match(/(\d+)px/)?.[1] ?? 10);
      return { width: [...text].length * size };
    },
    fillText: jest.fn(),
  } as unknown as CanvasRenderingContext2D;
}

it('keeps words shorter than 14 characters whole even at an oversized font', () => {
  expect(breakWord(context(), 'dickscription.', 60)).toEqual(['dickscription.']);
});

it('splits long words only after at least 14 Unicode characters', () => {
  expect(breakWord(context(), 'abcdefghijklmnopqrst', 60)).toEqual(['abcdefghijklmn', 'opqrst']);
  expect(breakWord(context(), '🍆'.repeat(16), 60)).toEqual(['🍆'.repeat(14), '🍆'.repeat(2)]);
});

it('reduces the font size to fit a whole short word instead of splitting it', () => {
  const ctx = context();
  expect(drawCardText(ctx, 'dickscription.', 0, 0, 600, 600)).toBe(true);
  expect(ctx.font).toBe('400 40px Pizzascript');
  expect(ctx.fillText).toHaveBeenCalledTimes(1);
  expect(ctx.fillText).toHaveBeenCalledWith('dickscription.', expect.any(Number), expect.any(Number));
});
