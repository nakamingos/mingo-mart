/** Dark ink on transparency needs a light backing on the dark theme. Sample the image itself,
 * not its square thumbnail: letterboxing around an opaque photograph isn't transparency. */
export function needsLightBacking(pixels: Uint8ClampedArray): boolean {
  let transparent = 0;
  let painted = 0;
  let dark = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] / 255;
    transparent += 1 - alpha;
    painted += alpha;
    // sRGB brightness: black/gray ink counts, light or colorful artwork doesn't.
    const brightness = (0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255;
    if (brightness < 0.35) dark += alpha;
  }
  return transparent > pixels.length / 4 * 0.01 && painted > 0 && dark / painted > 0.85;
}

/** Size of the contained artwork, leaving the thumbnail's outer margins clear. */
export function artworkBackingSize(width: number, height: number, ratio: number): string {
  const scale = Math.min(width / ratio, height);
  return `${scale * ratio}px ${scale}px`;
}

const checks = new Map<string, Promise<boolean>>();

/** Share work between the activity row and grids; never change the displayed image on failure. */
export function checkArtworkContrast(url: string): Promise<boolean> {
  const cached = checks.get(url);
  if (cached) return cached;

  const check = new Promise<boolean>((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const scale = 64 / Math.max(image.naturalWidth, image.naturalHeight);
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return resolve(false);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(needsLightBacking(context.getImageData(0, 0, canvas.width, canvas.height).data));
      } catch {
        // A server without CORS may display the image but forbid reading its pixels.
        resolve(false);
      }
    };
    image.onerror = () => resolve(false);
    image.src = url;
  });
  if (checks.size >= 256) checks.delete(checks.keys().next().value!);
  checks.set(url, check);
  return check;
}
