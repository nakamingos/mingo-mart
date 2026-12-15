import assert from 'node:assert/strict';
import test from 'node:test';

import { artworkBackingSize, needsLightBacking } from '../src/app/utils/artwork-contrast.ts';
import { normalizeDefaultBackground } from '../src/app/constants/background-color.ts';

test('dark ink on transparency gets a backing, opaque art and empty images do not', () => {
  assert.equal(needsLightBacking(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0])), true);
  assert.equal(needsLightBacking(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255])), false);
  assert.equal(needsLightBacking(new Uint8ClampedArray([0, 0, 0, 0])), false);
  assert.equal(needsLightBacking(new Uint8ClampedArray()), false);
});

test('white ink and colorful transparent art retain their original presentation', () => {
  assert.equal(needsLightBacking(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 0])), false);
  assert.equal(needsLightBacking(new Uint8ClampedArray([0, 255, 0, 255, 0, 0, 0, 0])), false);
});

test('anti-aliased dark strokes still get a backing', () => {
  assert.equal(needsLightBacking(new Uint8ClampedArray([0, 0, 0, 60, 0, 0, 0, 0])), true);
});

test('a backing fits the artwork rather than filling its letterbox margins', () => {
  assert.equal(artworkBackingSize(120, 120, 0.5), '60px 120px');
  assert.equal(artworkBackingSize(120, 120, 2), '120px 60px');
  assert.equal(artworkBackingSize(200, 100, 2), '200px 100px');
});

test('SQL null and text null both disable event backgrounds', () => {
  for (const value of [null, 'null', ' NULL ']) {
    assert.equal(normalizeDefaultBackground(value), 'transparent');
  }
  assert.equal(normalizeDefaultBackground(undefined), null);
  assert.equal(normalizeDefaultBackground('#00ff00'), '#00ff00');
});
