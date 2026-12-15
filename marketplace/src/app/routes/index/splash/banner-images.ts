import type { SplashImage } from '@/models/image.model';
import type { MarketItem } from '@/models/db';

/** A shuffled preview list must still contain each item and content hash only once. */
export function uniqueBannerPreviews<T extends Pick<MarketItem, 'hashId' | 'sha'>>(previews: T[]): T[] {
  const hashes = new Set<string>();
  const shas = new Set<string>();
  return previews.filter((preview) => {
    if (!preview.sha) return false;
    const hash = preview.hashId?.toLowerCase();
    const sha = preview.sha.toLowerCase().replace(/^0x/, '');
    if ((hash && hashes.has(hash)) || shas.has(sha)) return false;
    if (hash) hashes.add(hash);
    shas.add(sha);
    return true;
  });
}

function sameImage(a: SplashImage, b: SplashImage): boolean {
  if (a.type === 'loading' || b.type === 'loading') return false;
  return !!(a.hashId && b.hashId && a.hashId.toLowerCase() === b.hashId.toLowerCase()) || a.src === b.src;
}

/** Keep the row visible while a refresh is loading, without keeping duplicate artwork. */
export function bannerSlots(current: SplashImage[], count: number, placeholder: SplashImage): SplashImage[] {
  const images: SplashImage[] = [];
  for (let slot = 0; slot < count; slot++) {
    const image = current[slot] ?? placeholder;
    images.push(images.some((existing) => sameImage(existing, image)) ? placeholder : image);
  }
  return images;
}

/** Move an item to its new slot rather than showing it twice during a shuffled refresh.
 * Also handles a colored auction image replacing its grayscale preview in the center. */
export function placeBannerImage(images: SplashImage[], slot: number, image: SplashImage, placeholder: SplashImage): SplashImage[] {
  const next = [...images];
  const displaced = next[slot] ?? placeholder;
  next[slot] = image;
  for (let i = 0; i < next.length; i++) {
    if (i === slot || !sameImage(next[i], image)) continue;
    next[i] = !next.some((existing, index) => index !== i && sameImage(existing, displaced))
      ? displaced : placeholder;
  }
  return next;
}
