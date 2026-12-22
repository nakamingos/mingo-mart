import { Component, DestroyRef, ElementRef, HostListener, ViewChild, ChangeDetectionStrategy, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NavigationEnd, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { Store } from '@ngrx/store';
import { FormControl, FormGroup, FormsModule, ReactiveFormsModule } from '@angular/forms';

import { NgSelectModule } from '@ng-select/ng-select';
import { combineLatest, firstValueFrom, startWith, tap, withLatestFrom } from 'rxjs';

import { Web3Service } from '@/services/web3.service';
import { DataService } from '@/services/data.service';

import { GlobalState, HistoryItem } from '@/models/global-state';

import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import { selectMarketSlug } from '@/state/market/market-state.selectors';
import { selectCollections } from '@/state/data/data-state.selectors';
import { isGroupSlug } from '@/constants/collection-groups';

@Component({
  selector: 'app-search',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    ReactiveFormsModule,
    NgSelectModule
  ],
  templateUrl: './search.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './search.component.scss'
})

export class SearchComponent {

  @ViewChild('searchInput') searchInput!: ElementRef;

  searchBoxLoading: boolean = false;
  searchBoxError: boolean = false;

  /** Phones: no "Search:" in the hint (the header's box is narrow there) */
  private phoneQuery = typeof matchMedia !== 'undefined' ? matchMedia('(max-width: 800px)') : null;

  /**
   * The hints, longest first: the box shows the first that fits. In a collection (its grid pages
   * and its items' pages) a number is the item's number in it; elsewhere an ethscription number.
   */
  private static readonly HINTS = {
    collection: ['Search: 0x, ENS, Ethscription ID or item #', 'Search: 0x, ENS, Eths ID or item #', '0x, ENS, Eths ID or item #', '0x, ENS, eths ID, item#', '0x/ENS/ETHS ID/ITEM#'],
    other: ['Search: 0x, ens, Ethscription ID or #', '0x, ens, Ethscription id/#', '0x, ens, eths ID/#'],
  };

  /** The hint that fits the box (set by fitHint) */
  hint = signal(SearchComponent.HINTS.other[0]);
  /** On a collection's pages (not a group's, the home page or a profile) */
  private inCollection = false;
  private measure?: CanvasRenderingContext2D | null;

  /** The longest hint for this page that fits the box's width, without "Search:" on phones */
  private fitHint(): void {
    const input = this.searchInput?.nativeElement as HTMLInputElement | undefined;
    let hints = SearchComponent.HINTS[this.inCollection ? 'collection' : 'other'];
    if (this.phoneQuery?.matches) hints = hints.filter((hint) => !hint.startsWith('Search:'));
    if (!input || !input.clientWidth) {
      this.hint.set(hints[0]);
      return;
    }
    const style = getComputedStyle(input);
    // The box's width with no text in it (it drops the clear X's room then: see the styles), and
    // the last letter's blank column after it (a font pixel: a fifth of its size) can go past
    const room = input.clientWidth - parseFloat(style.paddingLeft) + parseFloat(style.fontSize) / 5;
    this.measure ??= document.createElement('canvas').getContext('2d');
    if (!this.measure) return;
    this.measure.font = `${style.fontSize} ${style.fontFamily}`;
    const width = (text: string) => this.measure!.measureText(style.textTransform === 'uppercase' ? text.toUpperCase() : text).width;
    this.hint.set(hints.find((hint) => width(hint) <= room) ?? hints[hints.length - 1]);
  }

  private queueFit = () => requestAnimationFrame(() => this.fitHint());

  theme$ = this.store.select(appStateSelectors.selectTheme);
  searchBox: FormGroup = new FormGroup({
    addressInput: new FormControl()
  });

  searchHistory$ = this.store.select(appStateSelectors.selectSearchHistory);
  historyActive$ = this.store.select(appStateSelectors.selectSearchHistoryActive);

  constructor(
    private store: Store<GlobalState>,
    private router: Router,
    private web3Svc: Web3Service,
    private dataSvc: DataService
  ) {
    // The hint: again when the page's collection, the box's width or the font changes
    combineLatest([this.store.select(selectMarketSlug), this.store.select(selectCollections), router.events.pipe(startWith(null))])
      .pipe(takeUntilDestroyed())
      .subscribe(([marketSlug, collections]) => {
        this.inCollection = !this.onPageWithoutCollection() && !!marketSlug && !isGroupSlug(marketSlug)
          && (collections ?? []).some((c) => c.slug === marketSlug);
        this.queueFit();
      });
    window.addEventListener('resize', this.queueFit);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('resize', this.queueFit));
    document.fonts?.ready.then(this.queueFit);
    router.events.pipe(
      withLatestFrom(this.store.select(appStateSelectors.selectIsSearchResult)),
      tap(([$event, isSearchResult]) => {
        if ($event instanceof NavigationEnd) {
          // console.log('NavigationEnd', {$event, isSearchResult});
          if (isSearchResult) {
            this.store.dispatch(appStateActions.setIsSearchResult({ isSearchResult: false }));
            this.searchBox.reset();
          }
        }
      })
    ).subscribe();
  }

  @HostListener('document:keydown.escape', ['$event'])
  keydownHandler($event: Event) {
    // console.log('keydownHandler', $event);
    this.unfocusInput();
  }

  async onSubmit($event: any): Promise<void> {
    this.searchBoxError = false;
    this.searchBoxLoading = true;

    try {
      // "#123" is the same as "123"
      const addressInput  = this.searchBox?.value?.addressInput?.toLowerCase().trim().replace(/^#(?=\d+$)/, '');

      const is0x = addressInput?.startsWith('0x');
      const isEns = addressInput?.includes('.eth');
      const isAddress = is0x && this.web3Svc.verifyAddress(addressInput);
      const possibleHashId = is0x && addressInput.length === 66;
      const isNumber = !isNaN(Number(addressInput));

      if (!isEns && !isAddress && !possibleHashId && !isNumber) throw new Error('Invalid Search Parameters');

      // The collection or group this page is in: none on the home page, wallet pages and items in
      // no collection
      const marketSlug = await firstValueFrom(this.store.select(selectMarketSlug));
      const collections = await firstValueFrom(this.store.select(selectCollections));
      const activeSlug = !this.onPageWithoutCollection() && marketSlug
        && (isGroupSlug(marketSlug) || collections.some((c) => c.slug === marketSlug)) ? marketSlug : null;
      const inCollection = !!activeSlug && !isGroupSlug(activeSlug);

      let address = addressInput;
      if (isEns) address = await this.web3Svc.getEnsOwner(addressInput);
      else address = this.web3Svc.verifyAddress(addressInput);

      // A wallet: its items in the collection or group, in one; elsewhere everything it owns (by
      // the name searched, if it's an ENS name)
      if (address && activeSlug) await this.router.navigate(['/', activeSlug, 'market', 'owned'], { queryParams: { address }});
      else if (address) await this.router.navigate(['/', isEns ? addressInput : address.toLowerCase()]);
      else if (possibleHashId) await this.router.navigate(['/', 'details', addressInput]);
      else if (isNumber) {
        // In a collection, a number is a token ID in it; elsewhere (groups too) an ethscription number
        const hashId = inCollection
          ? await this.dataSvc.getHashIdFromTokenId(activeSlug!, addressInput)
          : /^\d+$/.test(addressInput) ? await this.dataSvc.getHashIdFromEthscriptionNumber(addressInput) : null;
        if (hashId) await this.router.navigate(['/', 'details', hashId]);
        else throw new Error('Invalid Search Parameters');
      }
      else throw new Error('Invalid Search Parameters');

      // console.log({ isEns, isAddress, isTokenId, possibleHashId });
      let type = isEns ? 'ens' : isAddress ? 'address' : possibleHashId ? 'hashId' : 'unknown';

      this.store.dispatch(appStateActions.addSearchHistory({ item: { type, value: addressInput } }));
      this.store.dispatch(appStateActions.setSearchHistoryActive({ searchHistoryActive: false }));

      setTimeout(() => {
        this.store.dispatch(appStateActions.setIsSearchResult({ isSearchResult: true }));
      }, 200);
    } catch (error) {
      console.log(error);

      this.searchBoxError = true;
      this.searchBox.reset();
      setTimeout(() => this.searchBoxError = false, 5000);
    } finally {
      this.searchBoxLoading = false;
      this.unfocusInput();
    }
  }

  async onFocus($event: any): Promise<void> {
    // console.log('onFocus', $event);
    const searchHistory = await firstValueFrom(this.searchHistory$);
    if (!searchHistory.length) return;
    this.store.dispatch(appStateActions.setSearchHistoryActive({ searchHistoryActive: true }));
  }

  onBlur($event: any): void {
    // this.unfocusInput();
  }

  selectHistoryItem(item: any): void {
    // console.log('selectHistoryItem', item);
    this.searchBox.setValue({ addressInput: item });
    this.onSubmit(null);
  }

  removeHistoryItem(items: HistoryItem[], item: HistoryItem): void {
    // console.log('removeHistoryItem', item);
    this.store.dispatch(appStateActions.removeSearchHistory({ index: items.indexOf(item) }));
  }

  /** The home page or a profile (/<address or ENS name>): pages that aren't one collection's */
  private onPageWithoutCollection(): boolean {
    const segments = this.router.parseUrl(this.router.url).root.children['primary']?.segments ?? [];
    if (!segments.length) return true;
    const path = segments[0].path;
    return segments.length === 1 && (/^0x[0-9a-f]{40}$/i.test(path) || /^[^/]+\.eth$/i.test(path));
  }

  clearSearchHistory(): void {
    // console.log('removeAllHistory');
    this.store.dispatch(appStateActions.clearSearchHistory());
  }

  clearInput(): void {
    // console.log('clearInput');
    this.searchBox.reset();
    this.searchInput.nativeElement.focus();
  }

  unfocusInput(): void {
    this.searchInput.nativeElement.blur();
    this.store.dispatch(appStateActions.setSearchHistoryActive({ searchHistoryActive: false }));
  }
}
