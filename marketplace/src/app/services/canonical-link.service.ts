import { Injectable, DOCUMENT, Inject } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';

import { filter } from 'rxjs';

/** The site's own domain: the old one (and any other alias) points search engines here */
const SITE_ORIGIN = 'https://mingomart.net';
const SITE_HOSTS = ['mingomart.net', 'nakamingos.io'];

/**
 * Query parameters that make a different page (not just another view of one), so they stay in
 * the canonical URL: ?address= on a collection's Owned page is whose items they are. Sorts and
 * attribute filters are views of the same page and are left out.
 */
const PAGE_PARAMS = ['address'];

/**
 * Keeps a <link rel="canonical"> in the page's head: the page's URL without its sort, filters or
 * other view settings, on the site's own domain. Search engines then treat every sorted or filtered
 * version of a page (and the old domain's copy) as that one page.
 */
@Injectable({ providedIn: 'root' })
export class CanonicalLinkService {

  constructor(
    @Inject(DOCUMENT) private document: Document,
    private router: Router,
  ) {}

  start(): void {
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
    ).subscribe((event) => this.set(event.urlAfterRedirects));
  }

  private set(url: string): void {
    const [path, query] = url.split('#')[0].split('?');
    const params = new URLSearchParams(query ?? '');
    const kept = new URLSearchParams();
    for (const key of PAGE_PARAMS) {
      const value = params.get(key);
      if (value) kept.set(key, value);
    }

    const host = this.document.location.hostname;
    const isSite = SITE_HOSTS.some((site) => host === site || host.endsWith('.' + site));
    // Previews and local builds point at themselves
    const origin = isSite ? SITE_ORIGIN : this.document.location.origin;
    const href = origin + path + (kept.toString() ? '?' + kept.toString() : '');

    let link = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
    if (!link) {
      link = this.document.createElement('link');
      link.rel = 'canonical';
      this.document.head.appendChild(link);
    }
    link.href = href;
  }
}
