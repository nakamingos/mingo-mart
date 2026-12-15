/** Bump when generated artwork changes so browser and CDN caches request the new render. */
const IMAGE_RENDER_VERSION = 2;

export function staticImageUrl(baseUrl: string, sha: string): string {
  return `${baseUrl}/static/images/${sha}?render=${IMAGE_RENDER_VERSION}`;
}
