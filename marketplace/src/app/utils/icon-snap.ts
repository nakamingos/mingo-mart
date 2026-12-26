/**
 * Fits the site's pixel-art icons (the files in /buttons/ drawn as CSS masks) to the screen's pixels.
 *
 * At a screen scale that isn't a whole number (1.25, 1.6875…), or at a size that isn't a whole
 * multiple of an icon's art, its art pixels land on fractions of screen pixels, so some are drawn a
 * screen pixel wider than others. This sizes each icon so its art pixels are a whole number of screen
 * pixels (the nearest to its own size), then nudges it so its art lines up with the screen's pixels.
 * An icon whose art is already whole stays the size its styles give it.
 */

/**
 * Each pixel-art file in /buttons/: its viewBox, how many of its units one art pixel is, and where
 * its pixel grid starts (some are drawn a unit in from the edge). heart_7px and gavel_7px have
 * curves, so they aren't here.
 */
const ART: Record<string, { width: number; height: number; unit: number; offsetX?: number; offsetY?: number }> = {
  'arrow_5px.svg': { width: 5, height: 5, unit: 1 },
  'close_5px.svg': { width: 5, height: 5, unit: 1 },
  'plus_5px.svg': { width: 5, height: 5, unit: 1 },
  'double_arrow_up_5x6px.svg': { width: 5, height: 6, unit: 1 },
  'chat_12px.svg': { width: 12, height: 12, unit: 1 },
  'chat_hover_12px.svg': { width: 12, height: 12, unit: 1 },
  'settings_12px.svg': { width: 12, height: 12, unit: 1 },
  'reply_12px.svg': { width: 12, height: 12, unit: 1 },
  'react_12px.svg': { width: 12, height: 12, unit: 1 },
  'picture_12px.svg': { width: 12, height: 12, unit: 1 },
  'send_12px.svg': { width: 12, height: 12, unit: 1 },
  'save_12px.svg': { width: 12, height: 12, unit: 1 },
  'sync_12px.svg': { width: 12, height: 12, unit: 1 },
  'block_12px.svg': { width: 12, height: 12, unit: 1 },
  'trash_12px.svg': { width: 12, height: 12, unit: 1 },
  'copy_12px.svg': { width: 12, height: 12, unit: 1 },
  'menu_12px.svg': { width: 12, height: 12, unit: 1 },
  'theme_8px.svg': { width: 8, height: 8, unit: 1 },
  'external_6px.svg': { width: 6, height: 6, unit: 1 },
  'external_12px.svg': { width: 12, height: 12, unit: 1 },
  'github_logo_12px.svg': { width: 12, height: 12, unit: 1 },
  'wallet_12px.svg': { width: 12, height: 12, unit: 1 },
  'check_15x12px.svg': { width: 15, height: 12, unit: 3 },
  'expand_21px.svg': { width: 21, height: 21, unit: 3 },
  'collapse_21px.svg': { width: 21, height: 21, unit: 3 },
  'info_12px.svg': { width: 12, height: 12, unit: 1 },
  'discord_logo_12px.svg': { width: 12, height: 12, unit: 1 },
  'qrcode_12px.svg': { width: 12, height: 12, unit: 1 },
  'search_wallet_12px.svg': { width: 12, height: 12, unit: 1 },
  'walletconnect_24px.svg': { width: 24, height: 24, unit: 1 },
  'x_logo_12px.svg': { width: 12, height: 12, unit: 1 },
  'points_icon_7px.svg': { width: 7, height: 7, unit: 1 },
  'compact_grid_7px.svg': { width: 7, height: 7, unit: 1 },
  'compact_table_7px.svg': { width: 7, height: 7, unit: 1 },
  'grid_7px.svg': { width: 7, height: 7, unit: 1 },
  'money_7px.svg': { width: 7, height: 7, unit: 1 },
  'mosaic_7px.svg': { width: 7, height: 7, unit: 1 },
  'number_7px.svg': { width: 7, height: 7, unit: 1 },
  'table_7px.svg': { width: 7, height: 7, unit: 1 },
  'stack_12px.svg': { width: 12, height: 12, unit: 1 },
  'wide_grid_7px.svg': { width: 11, height: 7, unit: 1 },
  'wide_table_7px.svg': { width: 11, height: 7, unit: 1 },
};

/** Where the site draws mask icons. Only those whose mask is a file above are fitted. */
const CANDIDATES = [
  '.close-icon', '.arrow-icon', '.points-icon', '.external-icon', '.out-link-icon', '.chat-icon',
  '.theme-icon', '.expand-icon', '.check-icon', '.top-icon', '.x-icon', '.social-icon', '.icon',
  '.glyph', '.badge', '.search-icon', '.stack-icon',
].join(', ');

/** Sized by --size (the arrow's and X's margins follow it), not by width and height */
const SIZED_BY_VAR = '.close-icon, .arrow-icon';

export function startIconSnapping(): void {
  let queued = false;
  let resize = true;
  const queue = (withSizes: boolean) => {
    resize ||= withSizes;
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const sizes = resize;
      resize = false;
      snapAll(sizes);
    });
  };

  // (Not style changes: this sets icons' styles itself)
  new MutationObserver(() => queue(true)).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  window.addEventListener('resize', () => queue(true));
  // Anything scrolling (the page, a panel) can leave icons between screen pixels: lined up again
  // (once it stops on touch screens: every frame is a lot of work for old phones).
  const touch = matchMedia('(hover: none)');
  let settled: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener('scroll', () => {
    if (!touch.matches) return queue(false);
    clearTimeout(settled);
    settled = setTimeout(() => queue(false), 150);
  }, { capture: true, passive: true });
  document.addEventListener('transitionend', () => queue(false), true);
  document.addEventListener('animationend', () => queue(false), true);

  // The scale itself changing (zoom, a window moved to another screen)
  const watchScale = () => {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      queue(true);
      watchScale();
    }, { once: true });
  };
  watchScale();

  queue(true);
}

/** The icons fitted last time, and where their art's grid starts in each (CSS pixels) */
let fitted: { icon: HTMLElement; originX: number; originY: number }[] = [];

/** How far each icon is nudged now (CSS pixels); none if it isn't */
const nudges = new WeakMap<HTMLElement, [number, number]>();

/** Up to the next 1/64px, the step the browser stores sizes in (a hair under would lose a pixel) */
function up64(value: number): number {
  return Math.ceil(value * 64) / 64;
}

/** A mask-size or mask-position value in pixels: px, or % of the given length */
function length(value: string, of: number): number {
  return value.endsWith('%') ? (parseFloat(value) / 100) * of : parseFloat(value) || 0;
}

/** The file a mask draws, if it's one of ours */
function artOf(style: CSSStyleDeclaration): string | null {
  const image = style.maskImage || (style as any).webkitMaskImage || '';
  const match = /\/buttons\/([^"')]+)/.exec(image);
  return match && ART[match[1]] ? match[1] : null;
}

/** Each icon's own size from its styles (overrides taken off), then the size that makes its art whole */
function resizeAll(dpr: number): void {
  const icons = [...document.querySelectorAll<HTMLElement>(CANDIDATES)];

  // Off with last time's sizes, so the styles' own come through
  for (const icon of icons) {
    if (!icon.dataset['snapped']) continue;
    icon.style.removeProperty('--size');
    icon.style.removeProperty('width');
    icon.style.removeProperty('height');
    icon.style.removeProperty('mask-size');
    icon.style.removeProperty('mask-position');
    icon.style.removeProperty('-webkit-mask-size');
    icon.style.removeProperty('-webkit-mask-position');
    delete icon.dataset['snapped'];
  }

  const plans: { icon: HTMLElement; apply: () => void; origin: (f: number) => [number, number] }[] = [];
  for (const icon of icons) {
    const style = getComputedStyle(icon);
    const file = artOf(style);
    if (!file) continue;
    const art = ART[file];
    const boxWidth = parseFloat(style.width);
    const boxHeight = parseFloat(style.height);
    if (!boxWidth || !boxHeight) continue;

    // Where and how big the mask is drawn in the box
    const [sizeX = 'auto', sizeY = sizeX] = (style.maskSize || (style as any).webkitMaskSize || 'auto').split(' ');
    let maskWidth: number;
    let maskHeight: number;
    if (sizeX === 'contain' || sizeX === 'cover') {
      const scale = (sizeX === 'contain' ? Math.min : Math.max)(boxWidth / art.width, boxHeight / art.height);
      maskWidth = art.width * scale;
      maskHeight = art.height * scale;
    } else {
      maskWidth = sizeX === 'auto' ? art.width : length(sizeX, boxWidth);
      maskHeight = sizeY === 'auto' ? (maskWidth / art.width) * art.height : length(sizeY, boxHeight);
    }
    const [posX = '50%', posY = '50%'] = (style.maskPosition || (style as any).webkitMaskPosition || '50% 50%').split(' ');
    const maskX = posX.endsWith('%') ? (parseFloat(posX) / 100) * (boxWidth - maskWidth) : parseFloat(posX) || 0;
    const maskY = posY.endsWith('%') ? (parseFloat(posY) / 100) * (boxHeight - maskHeight) : parseFloat(posY) || 0;

    // An art pixel now, and the nearest whole number of screen pixels
    const scale = maskWidth / art.width;
    const artPixel = art.unit * scale * dpr;
    const whole = Math.max(1, Math.round(artPixel));
    const factor = Math.abs(artPixel - whole) < 0.01 ? 1 : whole / artPixel;
    const origin = (f: number): [number, number] => [
      maskX * f + (art.offsetX ?? 0) * scale * f,
      maskY * f + (art.offsetY ?? 0) * scale * f,
    ];

    if (factor === 1) {
      plans.push({ icon, apply: () => {}, origin: () => origin(1) });
      continue;
    }

    plans.push({
      icon,
      origin: () => origin(factor),  // where the grid starts once resized
      apply: () => {
        icon.dataset['snapped'] = '1';
        if (icon.matches(SIZED_BY_VAR)) {
          icon.style.setProperty('--size', `${up64(boxWidth * factor)}px`);
          return;
        }
        icon.style.width = `${up64(boxWidth * factor)}px`;
        icon.style.height = `${up64(boxHeight * factor)}px`;
        const size = `${up64(maskWidth * factor)}px ${up64(maskHeight * factor)}px`;
        const position = `${maskX * factor}px ${maskY * factor}px`;
        icon.style.setProperty('mask-size', size);
        icon.style.setProperty('-webkit-mask-size', size);
        icon.style.setProperty('mask-position', position);
        icon.style.setProperty('-webkit-mask-position', position);
      },
    });
  }

  for (const plan of plans) plan.apply();
  fitted = plans.map(({ icon, origin }) => {
    const [originX, originY] = origin(1);
    return { icon, originX, originY };
  });
}

/**
 * Each fitted icon nudged so its art's grid starts on a screen pixel. Only icons whose nudge changes
 * are touched: any change makes the browser draw that part of the page again.
 */
function alignAll(dpr: number): void {
  fitted = fitted.filter(({ icon }) => icon.isConnected);
  const rects = fitted.map(({ icon }) => icon.getBoundingClientRect());
  fitted.forEach(({ icon, originX, originY }, i) => {
    const { x, y, width } = rects[i];
    if (!width) return;
    const [nowX, nowY] = nudges.get(icon) ?? [0, 0];
    // Where it is without its nudge
    const artX = (x - nowX + originX) * dpr;
    const artY = (y - nowY + originY) * dpr;
    let dx = (Math.round(artX) - artX) / dpr;
    let dy = (Math.round(artY) - artY) / dpr;
    if (Math.abs(dx) <= 1e-3 && Math.abs(dy) <= 1e-3) dx = dy = 0;
    if (Math.abs(dx - nowX) <= 1e-3 && Math.abs(dy - nowY) <= 1e-3) return;
    nudges.set(icon, [dx, dy]);
    icon.style.translate = dx || dy ? `${dx}px ${dy}px` : '';
  });
}

/**
 * The scrollbars' width (base.scss): 10px, its arrows 5 art pixels of 2px, at the nearest whole
 * number of screen pixels per art pixel
 */
function sizeScrollbars(dpr: number): void {
  const perArtPixel = Math.max(1, Math.round(2 * dpr));
  document.documentElement.style.setProperty('--scrollbar-size', `${up64((5 * perArtPixel) / dpr)}px`);
}

function snapAll(withSizes: boolean): void {
  const dpr = devicePixelRatio;
  if (withSizes) {
    sizeScrollbars(dpr);
    resizeAll(dpr);
  }
  alignAll(dpr);
}
