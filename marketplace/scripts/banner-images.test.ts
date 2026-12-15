import assert from 'node:assert/strict';
import test from 'node:test';
import { bannerSlots, placeBannerImage, uniqueBannerPreviews } from '../src/app/routes/index/splash/banner-images.ts';
import type { SplashImage } from '../src/app/models/image.model.ts';

const placeholder: SplashImage = { src: '/loading.gif', type: 'loading' };
const art = (hashId: string): SplashImage => ({ hashId, src: `gray:${hashId}`, type: 'gray' });
const original = [art('a'), art('b'), art('c')];
const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
function assertUnique(images: SplashImage[]) {
  const artwork = images.filter(image => image.type !== 'loading');
  assert.equal(new Set(artwork.map(image => image.hashId)).size, artwork.length);
  assert.equal(new Set(artwork.map(image => image.src)).size, artwork.length);
}

test('every intermediate refresh stays unique regardless of shuffle and load completion order', () => {
  for (const shuffle of orders) {
    const target = shuffle.map(index => original[index]);
    for (const completion of orders) {
      let images = bannerSlots(original, 3, placeholder);
      for (const slot of completion) {
        images = placeBannerImage(images, slot, target[slot], placeholder);
        assertUnique(images);
        assert.equal(images.length, 3);
      }
      assert.deepEqual(images, target);
    }
  }
  assert.deepEqual(original.map(image => image.hashId), ['a', 'b', 'c']);
});

test('duplicate preview IDs or content hashes do not consume slots', () => {
  const previews = [
    { hashId: 'A', sha: 'abcd' },
    { hashId: 'a', sha: 'other' },
    { hashId: 'b', sha: '0xABCD' },
    { hashId: 'c', sha: 'cdef' },
    { hashId: 'd', sha: '' },
  ];
  assert.deepEqual(uniqueBannerPreviews(previews), [previews[0], previews[3]]);
});

test('a colored center image replaces its grayscale appearance instead of duplicating it', () => {
  const center: SplashImage = { hashId: 'a', src: 'color:a', type: 'mint' };
  const images = placeBannerImage(original, 1, center, placeholder);
  assertUnique(images);
  assert.deepEqual(images, [original[1], center, original[2]]);
});

test('changing the center position derives a fresh row without retaining the old overlay', () => {
  const center: SplashImage = { hashId: 'a', src: 'color:a', type: 'mint' };
  const desktop = placeBannerImage(original, 1, center, placeholder);
  const mobile = placeBannerImage(original, 2, center, placeholder);
  assertUnique(desktop);
  assertUnique(mobile);
  assert.equal(mobile.filter(image => image.type === 'mint').length, 1);
  assert.deepEqual(mobile, [original[2], original[1], center]);
});

test('initial rows clear duplicate artwork but retain loading placeholders and short row sizes', () => {
  const images = bannerSlots([original[0], original[0], placeholder], 3, placeholder);
  assertUnique(images);
  assert.deepEqual(images, [original[0], placeholder, placeholder]);
  assert.equal(bannerSlots(original, 2, placeholder).length, 2);
});

test('matching image URLs are deduplicated even when no item ID is available', () => {
  const image: SplashImage = { src: 'same-art', type: 'gray' };
  const centered = placeBannerImage([image, original[1]], 1, { ...image, type: 'mint' }, placeholder);
  assert.deepEqual(centered, [original[1], { ...image, type: 'mint' }]);
});
