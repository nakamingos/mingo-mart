import { RouterLink } from '@angular/router';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { Component, computed, effect, input, signal, untracked, ChangeDetectionStrategy, HostListener, ElementRef } from '@angular/core';
import { CommonModule } from '@angular/common';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';

import { distinctUntilChanged, map, of, switchMap } from 'rxjs';
import { formatEther } from 'viem';

import { Collection } from '@/models/data.state';
import { MarketItem } from '@/models/db';

import { DataService } from '@/services/data.service';
import { normalizeDefaultBackground } from '@/constants/background-color';
import { TooltipDirective } from '@/directives/tooltip.directive';
import { InfoCardComponent } from '@/components/info-card/info-card.component';
import { formatUsd } from '@/utils/format-numbers';

import { Store } from '@ngrx/store';
import { GlobalState } from '@/models/global-state';
import * as dataStateSelectors from '@/state/data/data-state.selectors';

interface Stat {
  label: string;
  value: string;
  /** An ETH amount's worth in USD, for its tooltip */
  usd?: string;
}

/**
 * The collection's name, then a row of numbers on the right: floor price, volume (24 hours, 7 days,
 * 30 days, all time), how many are listed, and owners, each only when it has something to show.
 * Floor and listed come from the page's own listings; the rest from fetch_collection_stats.
 * Beside the name: the collection's links (website, X, Discord), and an info button that opens a
 * card with its description.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  selector: 'app-stats',
  imports: [RouterLink, WalletAddressDirective, TooltipDirective, CommonModule, InfoCardComponent],
  templateUrl: './stats.component.html',
  styleUrls: ['./stats.component.scss']
})
export class StatsComponent {

  collection = input<Collection | null>();
  listings = input<MarketItem[] | null>();

  private stats = toSignal(toObservable(this.collection).pipe(
    map((collection) => collection?.slug),
    distinctUntilChanged(),
    switchMap((slug) => slug ? this.dataSvc.fetchCollectionStats(slug) : of(null)),
  ));

  /** Lowest listing price, in ETH (a bundle's price is for all its items, so bundles don't count) */
  private floor = computed(() => {
    const prices = (this.listings() ?? [])
      .filter((item) => item.listing || (item.externalListing?.bundleSize ?? 1) <= 1)
      .map((item) => (item.listing ?? item.externalListing)?.minValue)
      .filter((value): value is string => !!value)
      .map((value) => Number(formatEther(BigInt(value))));
    return prices.length ? Math.min(...prices) : null;
  });

  /** USD per ETH (0 until it's in) */
  private usd = toSignal(this.store.select(dataStateSelectors.selectUsd), { initialValue: 0 });

  items = computed<Stat[]>(() => {
    const stats = this.stats();
    const usdPerEth = this.usd();
    // An ETH amount, with its worth in USD for the tooltip once the price is in
    const ethStat = (label: string, value: number): Stat =>
      ({ label, value: eth(value), usd: usdPerEth ? formatUsd(value * usdPerEth) : undefined });
    const listings = this.listings();
    const supply = this.collection()?.supply;
    const items: Stat[] = [];

    // Each number shows only when there's something to say: no listings, no floor or listed;
    // no sales in a period, no volume for it; a single owner, no owners
    const floor = this.floor();
    if (floor !== null) items.push(ethStat('Floor Price', floor));

    if (stats) {
      // A sale in the last day shows 24H in 7D's place
      if (stats.volume24h > 0) items.push(ethStat('24H Volume', stats.volume24h));
      else if (stats.volume7d > 0) items.push(ethStat('7D Volume', stats.volume7d));
      if (stats.volume30d > 0) items.push(ethStat('30D Volume', stats.volume30d));
      if (stats.volume > 0) items.push(ethStat('Total Volume', stats.volume));
    }

    if (listings?.length) {
      const share = supply ? ` (${percent(listings.length / supply)})` : '';
      items.push({ label: 'Listed', value: count(listings.length) + share });
    }

    // Unique owners, and as a share of the supply (how spread out the collection is)
    if (stats && stats.owners > 1) {
      const share = supply ? ` (${percent(stats.owners / supply)})` : '';
      items.push({ label: 'Owners (Unique)', value: count(stats.owners) + share });
    }
    return items;
  });

  /** The info card */
  infoOpen = signal(false);
  /** It opens above the name, over the banner, when there's room there under the header (else below) */
  infoAbove = signal(true);
  /** Hidden for the moment it's measured, so it doesn't show above and then jump below */
  infoPlacing = signal(false);

  private slug = computed(() => this.collection()?.slug);

  imageBackground = computed(() => normalizeDefaultBackground(this.collection()?.defaultBackground));

  constructor(private dataSvc: DataService, private el: ElementRef<HTMLElement>, private store: Store<GlobalState>) {
    // Another collection: the card closes
    effect(() => {
      this.slug();
      untracked(() => this.infoOpen.set(false));
    });
  }

  toggleInfo(event: Event): void {
    // Or the document click below would close it again
    event.stopPropagation();
    if (this.infoOpen()) {
      this.infoOpen.set(false);
      return;
    }
    this.infoAbove.set(true);
    this.infoPlacing.set(true);
    this.infoOpen.set(true);
    setTimeout(() => this.placeInfo());
  }

  /** Above the name if it fits between the header and the name line, else below */
  private placeInfo(): void {
    const host = this.el.nativeElement;
    const card = host.querySelector('app-info-card');
    const line = host.querySelector('.name-wrapper');
    if (card && line) {
      const headerBottom = document.querySelector('app-header')?.getBoundingClientRect().bottom ?? 0;
      // The card, its 1.2rem gap above the name, and room for its shadow
      const needed = card.getBoundingClientRect().height + 12 + 5;
      this.infoAbove.set(line.getBoundingClientRect().top - headerBottom >= needed);
    }
    this.infoPlacing.set(false);
  }

  /** A click anywhere else, or Escape, closes the card */
  @HostListener('document:click')
  @HostListener('document:keydown.escape')
  closeInfo(): void {
    if (this.infoOpen()) this.infoOpen.set(false);
  }

  /** The X link: a handle ("nakamingos", "@nakamingos") or a full address */
  xUrl(twitter?: string | null): string | null {
    const value = twitter?.trim();
    if (!value) return null;
    if (/^https?:\/\//i.test(value)) return value;
    return `https://x.com/${value.replace(/^@/, '')}`;
  }
}

/** "Ξ68.3", "Ξ0.0042", "Ξ1,208" */
function eth(value: number): string {
  const digits = value >= 100 ? 0 : value >= 1 ? 1 : value > 0 ? 4 : 0;
  return `Ξ${value.toLocaleString('en-US', { maximumFractionDigits: digits })}`;
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** "3.2%", "<0.1%" */
function percent(share: number): string {
  if (share > 0 && share < .001) return '<0.1%';
  return `${(share * 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
}
