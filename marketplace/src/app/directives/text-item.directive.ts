import { Directive, ElementRef } from '@angular/core';

/** Each stored item file's text, or null when it isn't text (fetched once per URL) */
const texts = new Map<string, Promise<string | null>>();

/** A stored item file's text, if it's a text ethscription's (stored as its text, not a picture) */
export function fetchItemText(url: string): Promise<string | null> {
  if (!texts.has(url)) {
    texts.set(url, fetch(url)
      .then(async (response) => response.ok && (response.headers.get('content-type') ?? '').startsWith('text/')
        ? await response.text()
        : null)
      .catch(() => null));
  }
  return texts.get(url)!;
}

/**
 * Shows a text ethscription's text in place of its <img> (a .text-item box after it; the <img> is
 * hidden). Sized to the picture's box, so the text scales with the card.
 */
export function showTextItem(img: HTMLImageElement, text: string): void {
  const parent = img.parentElement;
  if (!parent || parent.querySelector(':scope > pre.text-item')) return;
  const box = document.createElement('pre');
  box.className = 'text-item';
  box.textContent = text.trim();
  parent.insertBefore(box, img.nextSibling);
  img.style.display = 'none';
  parent.style.containerType = 'inline-size';
}

/**
 * On an item's <img> (lazy-loaded ones are handled by RetryImageHooks instead): when the file won't load as a picture because it's a text ethscription's
 * text, the text is shown in its place (a .text-item box, as ethscriptions.com does), not
 * selectable or clickable, so the card's link and hover work as for a picture.
 */
@Directive({
  selector: 'img[appTextItem]',
  standalone: true,
  host: { '(error)': 'onError()' },
})
export class TextItemDirective {

  private tried = false;

  constructor(private el: ElementRef<HTMLImageElement>) {}

  async onError(): Promise<void> {
    const img = this.el.nativeElement;
    const src = img.currentSrc || img.src;
    if (this.tried || !src || src.startsWith('data:') || src.endsWith('.gif')) return;
    this.tried = true;

    const text = await fetchItemText(src);
    if (text !== null) showTextItem(img, text);
  }
}
