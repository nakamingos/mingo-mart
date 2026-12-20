import { AfterViewInit, Component, ElementRef, HostListener, OnDestroy, computed, effect, input, signal, untracked, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, DecimalPipe, LowerCasePipe, NgTemplateOutlet } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';

import { combineLatest, from, map, of, switchMap } from 'rxjs';
import { toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';

import { selectConfig, selectWalletAddress } from '@/state/app/app-state.selectors';
import { setCreateConversationWithAddress } from '@/state/chat/chat.actions';

import { GlobalState } from '@/models/global-state';
import { MarketType } from '@/models/market.state';
import { Collection } from '@/models/data.state';
import { MarketItem } from '@/models/db';
import { WalletProfile } from '@/models/profile';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { AddressVenueLogoComponent } from '@/components/address-venue-logo/address-venue-logo.component';
import { InfoCardComponent } from '@/components/info-card/info-card.component';
import { ProfileEditorComponent } from '@/components/profile-editor/profile-editor.component';
import { TooltipDirective } from '@/directives/tooltip.directive';

import { ChatService } from '@/services/chat.service';
import { OwnProfileService } from '@/services/own-profile.service';
import { Web3Service } from '@/services/web3.service';

import { environment } from '@environments/environment';


@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    DecimalPipe,
    LowerCasePipe,
    NgTemplateOutlet,

    RouterModule,
    WalletAddressDirective,
    AddressVenueLogoComponent,
    InfoCardComponent,
    ProfileEditorComponent,
    TooltipDirective,
  ],
  selector: 'app-market-header',
  templateUrl: './market-header.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market-header.component.scss']
})
export class MarketHeaderComponent implements AfterViewInit, OnDestroy {

  env = environment;

  marketTitles: { [key in MarketType]: string } = {
    all: 'All %collectionName%',
    listings: ' %collectionName% for Sale',
    owned: ' %collectionName% Owned',
    activity: 'Activity',
    auctions: 'Auctions',
    // user: 'Owned Inscriptions',
  };

  marketType = input.required<MarketType>();
  /** None on the wallet page (wallet/:address), which has every collection's items */
  collection = input<Collection | null>(null);
  marketItemData = input.required<{ data: MarketItem[]; total: number; }>();
  /** The wallet page: the wallet's ethscriptions.com profile, if it has one */
  profile = input<WalletProfile | null>(null);
  /** The comments column is beside the grid: the Edit Profile button ends where the grid does */
  besideComments = input(false);

  /** The profile's info card (its bio) */
  infoOpen = signal(false);
  /** Your own profile's editor (closed only by its x: what's typed isn't lost to a stray click) */
  editorOpen = signal(false);
  /** Whether the profile picture loaded (a broken one isn't shown) */
  pictureFailed = signal(false);

  /** Sizes the profile picture to the three lines beside it (they can wrap) */
  private linesObserver = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(([entry]) => {
    const height = Math.round(entry.target.getBoundingClientRect().height);
    this.el.nativeElement.style.setProperty('--picture-size', `${height}px`);
    // Pixel art or not depends on the size it's drawn at: again now it has one (it can load before,
    // e.g. in a background tab, while it's still tiny)
    const picture = this.el.nativeElement.querySelector<HTMLImageElement>('img.profile-picture');
    if (picture?.complete) this.markPixelArt(picture);
  });

  /** The wallet page: how many collections its items are from */
  collectionCount = computed(() => new Set(this.marketItemData().data.map((item) => item.slug)).size);

  config$ = this.store.select(selectConfig);
  walletAddress$ = this.store.select(selectWalletAddress);

  // ?address= on a collection's Owned page; the path on the wallet page, where it can be an ENS name
  routeParamAddress$ = combineLatest([this.route.paramMap, this.route.queryParams]).pipe(
    map(([params, queryParams]) => queryParams['address'] ?? params.get('address') ?? null),
    switchMap((address) => address ? from(this.web3Svc.resolveAddress(address)) : of(null)),
    map((address) => address ?? undefined),
  );

  /** Your own wallet page (mainnet only, like reading profiles): its address */
  private ownAddress = toSignal(combineLatest([this.routeParamAddress$, this.walletAddress$]).pipe(
    map(([address, wallet]) => !this.collection() && environment.chainId === 1 && !!address && address.toLowerCase() === wallet ? address.toLowerCase() : null),
  ), { initialValue: null });

  isChattable$ = this.routeParamAddress$.pipe(
    switchMap((address) => address ? from(this.chatSvc.checkIfUserIsOnNetwork(address)) : of(false)),
  )

  constructor(
    private store: Store<GlobalState>,
    private route: ActivatedRoute,
    private chatSvc: ChatService,
    private web3Svc: Web3Service,
    private el: ElementRef<HTMLElement>,
    private ownProfileSvc: OwnProfileService,
  ) {
    // Another wallet's profile: its card closed, its picture tried, its banner fetched ahead of
    // the card (some are slow, e.g. on Arweave)
    effect(() => {
      const banner = this.profile()?.banner;
      if (banner) new Image().src = banner;
      untracked(() => {
        this.infoOpen.set(false);
        this.editorOpen.set(false);
        this.pictureFailed.set(false);
      });
    });


    // Your own wallet page: the side panel offers its editor on phones
    effect(() => {
      const address = this.ownAddress();
      const profile = this.profile();
      untracked(() => this.ownProfileSvc.current.set(address ? { address, profile } : null));
    });
  }

  closeEditor(): void {
    this.editorOpen.set(false);
  }

  ngAfterViewInit(): void {
    const lines = this.el.nativeElement.querySelector('.header-wrapper > .left');
    if (lines) this.linesObserver?.observe(lines);
  }

  ngOnDestroy(): void {
    this.linesObserver?.disconnect();
    this.ownProfileSvc.current.set(null);
  }

  toggleInfo(event: Event): void {
    event.stopPropagation();
    this.editorOpen.set(false);
    this.infoOpen.update((open) => !open);
  }

  toggleEditor(event: Event): void {
    event.stopPropagation();
    this.infoOpen.set(false);
    if (this.editorOpen()) this.closeEditor();
    else this.editorOpen.set(true);
  }

  @HostListener('document:click')
  @HostListener('document:keydown.escape')
  closeInfo(): void {
    this.infoOpen.set(false);
  }

  /** Small pixel art is drawn in blocks when it's scaled up, not blurred; photos as they are */
  markPixelArt(img: HTMLImageElement): void {
    img.classList.toggle('pixelated', img.naturalWidth > 0 && img.naturalWidth * 2 <= img.clientWidth * devicePixelRatio);
  }

  /**
   * Initiates the creation of a chat conversation with a specific address
   * @param address - The wallet address to start a conversation with
   */
  async createConversation(address: string) {
    this.store.dispatch(setCreateConversationWithAddress({ address }));
  }
}
