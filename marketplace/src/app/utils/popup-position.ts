/** What a pop-up points at, in window pixels: the middle across, and the top and bottom edges */
export interface PopupAnchor {
  x: number;
  top: number;
  bottom: number;
}

/** How close a pop-up comes to the window's sides, and to the site's header */
const MARGIN = 8;

/** The bottom edge of the site's fixed header: a pop-up above that would be hidden under it */
function headerBottom(): number {
  return document.querySelector('app-header')?.getBoundingClientRect().bottom ?? 0;
}

/**
 * Where a pop-up (position: fixed) goes: centered on its anchor and `gap` above it, or `gap` below
 * it if there isn't room above (under the site's header), and kept inside the window's sides.
 */
export function placeAbove(
  size: { width: number; height: number },
  anchor: PopupAnchor,
  gap: number,
): { left: number; top: number } {
  const maxLeft = window.innerWidth - size.width - MARGIN;
  const left = Math.max(MARGIN, Math.min(anchor.x - size.width / 2, maxLeft));
  const above = anchor.top - gap - size.height;
  const top = above >= headerBottom() + MARGIN ? above : anchor.bottom + gap;
  return { left, top };
}
