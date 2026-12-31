import { Component, ElementRef, ViewChild, ChangeDetectionStrategy, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { CommonModule } from '@angular/common';
import { ActivatedRoute, RouterModule } from '@angular/router';
import { FormArray, FormBuilder, FormControl, FormsModule, ReactiveFormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { NgxPaginationModule } from 'ngx-pagination';
import { LazyImageModule } from '@/modules/lazy-image.module';

import { combineLatest, filter, from, map, of, shareReplay, startWith, switchMap, tap } from 'rxjs';

import { ActivityFilterComponent } from './components/activity-filter/activity-filter.component';
import { WalletActivityComponent } from './components/wallet-activity/wallet-activity.component';
import { MarketSortsComponent } from './components/market-sorts/market-sorts.component';
import { MarketHeaderComponent } from './components/market-header/market-header.component';

import { MarketItemGridComponent } from '@/components/market-item-grid/market-item-grid.component';
import { CommentsComponent } from '@/components/comments/comments.component';
import { MarketFiltersComponent } from '@/routes/market/components/market-filters/market-filters.component';
import { SlideoutComponent } from '@/components/slideout/slideout.component';

import { MarketItem } from '@/models/db';
import { GlobalState, Notification, TraitFilter } from '@/models/global-state';

import { DataService } from '@/services/data.service';
import { formatEther } from 'viem';
import { purchaseRow, sameBasket, sameVaultMembers, type EscrowPurchaseRow, type PurchaseRow } from '@/utils/transaction-guards';
import { openSeaPurchases } from '@/utils/opensea-purchase';
import { txErrorMessage } from '@/utils/tx-error-message';
import { Web3Service, type WalletIntent } from '@/services/web3.service';
import { UtilService } from '@/services/util.service';

import { WeiToEthPipe } from '@/pipes/wei-to-eth.pipe';
import { CalcPipe } from '@/pipes/calculate.pipe';
import { FormatCashPipe } from '@/pipes/format-cash.pipe';
import { AddressPipe } from '@/pipes/address.pipe';
import { VenueLogoComponent } from '@/components/venue-logo/venue-logo.component';
import { GridDisplayToggleComponent } from '@/components/grid-display-toggle/grid-display-toggle.component';
import { GridDisplayService, ONE_ROW_MAX } from '@/services/grid-display.service';

import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as appStateActions from '@/state/app/app-state.actions';
import * as dataStateSelectors from '@/state/data/data-state.selectors';
import * as marketStateSelectors from '@/state/market/market-state.selectors';
import { upsertNotification } from '@/state/notification/notification.actions';
import { ExternalEscrowVenue, getExternalEscrow, getExternalEscrowByVenue } from '@/constants/escrow-venues';
import { groupNumberLabel, sortsFor } from '@/constants/sorts';
import { MarketSortService } from '@/services/market-sort.service';
import { MarketViewService } from '@/services/market-view.service';
import { groupVaults, type VaultSelection, type VaultMember } from '@/utils/vault-transfer';
import { EMBLEM_VAULT_WRAPPER_ADDRESS, wrapperToTransfer } from '@/constants/event-venues';
import { canHover } from '@/utils/can-hover';

import { environment } from '@environments/environment';

interface TransferPreview {
  owner: string;
  direct: MarketItem[];
  vaults: (VaultSelection & { members: VaultMember[] })[];
  items: VaultMember[];
  extraCount: number;
}

const defaultActionState = {
  canList: false,
  canTransfer: false,
  canWithdraw: false,
  canEscrow: false,
};

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,
    NgxPaginationModule,
    FormsModule,
    ReactiveFormsModule,

    MarketHeaderComponent,
    MarketItemGridComponent,
    MarketFiltersComponent,
    SlideoutComponent,
    MarketSortsComponent,
    ActivityFilterComponent,
    WalletActivityComponent,
    CommentsComponent,
    VenueLogoComponent,
    GridDisplayToggleComponent,

    WeiToEthPipe,
    CalcPipe,
    FormatCashPipe,
    AddressPipe,
  ],
  selector: 'app-market-item-grid-view',
  templateUrl: './market.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./market.component.scss']
})

export class MarketComponent {

  @ViewChild(MarketItemGridComponent) private itemGrid?: MarketItemGridComponent;
  @ViewChild('transferAddressInput') transferAddressInput!: ElementRef<HTMLInputElement>;

  env = environment;

  escrowAddress = environment.marketAddress;

  /**
   * The wallet page (/<address or ENS name>): the Owned grid of every collection, mixed. No
   * collection, so no attribute filters.
   */
  isWalletPage = this.route.snapshot.data['walletPage'] === true;
  sortsFor = sortsFor;
  /** A mouse: the grids show an item's checkbox on hover */
  canHover = canHover();
  groupNumberLabel = groupNumberLabel;

  filtersVisible: boolean = false;

  bulkActionsForm = this.fb.group({
    listingItems: this.fb.array([]),
    escrowItems: this.fb.array([]),
    withdrawItems: this.fb.array([]),
  });

  selectedMarketItemsFormArray: FormArray = this.fb.array([]);
  transferAddress = new FormControl<string | null>('');

  selected: { [string: MarketItem['hashId']]: MarketItem } = {};
  deselected: MarketItem[] = [];
  selectedValue: string = '';

  selectMultipleActive: boolean = false;
  /**
   * The Select menu was opened by picking a checkbox (not the Select button): the grids keep
   * selecting by the checkbox only, the cards still their items' links
   */
  selectOpenedByPick: boolean = false;
  selectAll: boolean = false;

  isListingBulk: boolean = false;
  isTransferingBulk: boolean = false;
  isEscrowingBulk: boolean = false;
  isWithdrawingBulk: boolean = false;
  isBuyingBulk: boolean = false;

  actionsState: {
    canList: boolean,
    canTransfer: boolean,
    canWithdraw: boolean,
    canEscrow: boolean,
  } = defaultActionState;

  globalConfig$ = this.store.select(appStateSelectors.selectConfig);
  activeCollection$ = this.store.select(dataStateSelectors.selectActiveCollection);
  walletAddress$ = this.store.select(appStateSelectors.selectWalletAddress);
  /** The connected wallet, as the page shows it (who holds a wrapped item's wrapper) */
  private walletAddress = toSignal(this.walletAddress$);

  // ?address= on a collection's Owned page; the path on the wallet page, where it can be an ENS name
  routeParamAddress$ = combineLatest([this.route.paramMap, this.route.queryParams]).pipe(
    map(([params, queryParams]) => queryParams['address'] ?? params.get('address') ?? null),
    switchMap((address) => address ? from(this.web3Svc.resolveAddress(address)) : of(null)),
    map((address) => address ?? undefined),
  );

  /**
   * The wallet page's ethscriptions.com profile (name, picture, banner, bio), for its header:
   * undefined while it loads, null if the wallet has none
   */
  profile$ = this.isWalletPage
    ? this.routeParamAddress$.pipe(
      // Again when it's saved (the profile editor)
      switchMap((address) => address
        ? this.dataSvc.profileSaved$.pipe(
          filter((saved) => saved === address.toLowerCase()),
          startWith(address),
          switchMap(() => from(this.dataSvc.fetchWalletProfile(address))),
          startWith(undefined),
        )
        : of(null)),
      shareReplay({ bufferSize: 1, refCount: true }),
    )
    : of(null);

  slideoutActive$ = this.store.select(appStateSelectors.selectSlideoutActive).pipe(
    tap((slideoutActive: boolean) => {
      if (!slideoutActive) this.resetState();
    })
  );

  activeSort$ = this.store.select(marketStateSelectors.selectActiveSort);
  marketType$ = this.store.select(marketStateSelectors.selectMarketType)
  activeMarketRouteData$ = this.store.select(marketStateSelectors.selectActiveMarketRouteData).pipe(
    tap(() => {
      this.clearSelectedAndClose(false);
    })
  );

  activeTraitFilters$ = this.store.select(marketStateSelectors.selectActiveTraitFilters).pipe(
    map((traitFilters: any) => {
      const traitFiltersCopy = { ...traitFilters };
      delete traitFiltersCopy['address'];
      return traitFiltersCopy as TraitFilter;
    })
  );

  indexerIsBehind$ = this.store.select(appStateSelectors.selectIndexerIsBehind);

  advancedMode$ = this.store.select(appStateSelectors.selectAdvancedMode);
  usd$ = this.store.select(dataStateSelectors.selectUsd);

  ceil = Math.ceil;
  oneRowMax = ONE_ROW_MAX;
  objectKeys = Object.keys;
  objectValues = Object.values;

  countActiveTraitFilters(filters: TraitFilter | null | undefined): number {
    if (!filters) return 0;

    return Object.values(filters).reduce((count, value) => {
      if (Array.isArray(value)) return count + value.filter(Boolean).length;
      return value ? count + 1 : count;
    }, 0);
  }

  constructor(
    private store: Store<GlobalState>,
    public dataSvc: DataService,
    public web3Svc: Web3Service,
    private utilSvc: UtilService,
    private fb: FormBuilder,
    private route: ActivatedRoute,
    public gridDisplay: GridDisplayService,
    public marketSortSvc: MarketSortService,
    public marketView: MarketViewService,
    private el: ElementRef<HTMLElement>,
  ) {}

  /**
   * Call before a pick opens or closes the Select menu: the grid stays where it is on the screen, and
   * what's above it moves instead (the page scrolls by however much that changed). Not for the Select
   * button itself: that stays under the cursor, and the grid moves.
   */
  private holdGrid(): void {
    const gridTop = () => this.el.nativeElement.querySelector('.grid-area-wrapper')?.getBoundingClientRect().top;
    const before = gridTop();
    if (before === undefined) return;
    // The browser's own version of this holds whatever is at the top of the screen instead
    const root = document.documentElement;
    root.style.setProperty('overflow-anchor', 'none');
    // The change is on the page by then, and not painted yet
    requestAnimationFrame(() => {
      const after = gridTop();
      if (after !== undefined) window.scrollBy({ top: after - before, behavior: 'instant' });
      requestAnimationFrame(() => root.style.removeProperty('overflow-anchor'));
    });
  }

  /**
   * Executes a batch action on selected items
   * @param type - The type of batch action to perform (transfer, escrow, withdraw, list, or sweep)
   */
  async batchAction(type: 'transfer' | 'escrow' | 'withdraw' | 'list' | 'sweep'): Promise<void> {
    if (!Object.keys(this.selected).length) return;

    if (type === 'sweep') await this.buySelected();
    if (type === 'transfer') await this.transferSelected();
    if (type === 'escrow') await this.escrowSelected();
    if (type === 'list') await this.listSelected();
    if (type === 'withdraw') await this.withdrawSelected();
  }

  buyPreview = signal<{ wallet: WalletIntent; rows: PurchaseRow[]; total: string; itemCount: number; openSeaCount: number } | null>(null);
  buyError = signal('');
  buying = signal(false);
  private buyGeneration = 0;
  readonly number = Number;

  get hasSelectedOpenSeaBundle(): boolean {
    return Object.values(this.selected).some(item => !item.listing && item.externalListing?.venue === 'opensea'
      && item.externalListing.bundleSize !== 1);
  }

  private async eligiblePurchases(buyer: string) {
    const selected = Object.values(this.selected);
    const isOpenSea = (item: MarketItem) => !item.listing && item.externalListing?.venue === 'opensea';
    const openSea = selected.filter(isOpenSea);
    const [checked, listings] = await Promise.all([
      this.checkSelected(true, selected.filter(item => !isOpenSea(item))),
      this.dataSvc.getOpenSeaListingRows(openSea.map(item => item.hashId)),
    ]);
    const { inEscrow, notInEscrow, invalid, inVenueEscrow } = checked;
    const external = await this.filterVenueBuyable(inVenueEscrow);
    const native = inEscrow.filter(item => !!item.listing);
    const openSeaRows = await Promise.all(openSeaPurchases(openSea, listings, buyer, EMBLEM_VAULT_WRAPPER_ADDRESS)
      .map(async row => ({ ...row, members: await this.dataSvc.transferVaultMembers(row.vault, row.seller) })));
    const includedOpenSea = new Set(openSeaRows.flatMap(row => row.vault.selected));
    const rows: PurchaseRow[] = [
      ...native.map(item => purchaseRow(item, false)),
      ...external.map(item => purchaseRow(item, true)),
      ...openSeaRows,
    ];
    const excluded = [
      ...notInEscrow, ...inEscrow.filter(item => !item.listing), ...invalid.filter(item => !external.includes(item)),
      ...openSea.filter(item => !includedOpenSea.has(item.hashId)),
    ];
    return { rows, excluded };
  }

  async buySelected(): Promise<void> {
    if (this.buying()) return;
    const generation = ++this.buyGeneration;
    this.buyPreview.set(null);
    this.buyError.set('');
    this.isBuyingBulk = true;
    this.store.dispatch(appStateActions.setSlideoutActive({ slideoutActive: true }));
    try {
      const wallet = this.web3Svc.captureWallet();
      const { rows, excluded } = await this.eligiblePurchases(wallet.address);
      if (generation !== this.buyGeneration) return;
      this.web3Svc.assertWallet(wallet);
      this.deselected = excluded;
      this.buyPreview.set({
        wallet, rows, total: formatEther(rows.reduce((sum, row) => sum + row.price, 0n)),
        itemCount: rows.reduce((count, row) => count + (row.venue === 'opensea' ? row.members.length : 1), 0),
        openSeaCount: rows.filter(row => row.venue === 'opensea').length,
      });
    } catch (error) {
      if (generation === this.buyGeneration) this.buyError.set(txErrorMessage(error));
    }
  }

  transferPreview = signal<TransferPreview | null>(null);
  transferError = signal('');
  submittingTransfer = signal(false);
  private transferGeneration = 0;

  async transferSelected(): Promise<void> {
    const generation = ++this.transferGeneration;
    const owner = this.walletAddress()?.toLowerCase();
    this.transferPreview.set(null);
    this.transferError.set('');
    this.isTransferingBulk = true;
    this.store.dispatch(appStateActions.setSlideoutActive({ slideoutActive: true }));

    try {
      if (!owner) throw new Error('No wallet');
      const { inEscrow, notInEscrow: direct, invalid, wrapped } = await this.checkSelected();
      if (generation !== this.transferGeneration) return;
      const eligible = wrapped.flatMap(item => {
        const wrapper = wrapperToTransfer(item.wrap, owner);
        return wrapper ? [{ ...wrapper, hashId: item.hashId }] : [];
      });
      const groups = groupVaults(eligible);
      const vaults = await Promise.all(groups.map(async group => ({
        ...group, members: await this.dataSvc.transferVaultMembers(group, owner),
      })));
      if (generation !== this.transferGeneration) return;
      if (owner !== this.walletAddress()?.toLowerCase()) throw new Error('Wallet changed');
      this.deselected = [...inEscrow, ...invalid.filter(item => !eligible.some(selected => selected.hashId === item.hashId))];
      const items = [...direct, ...vaults.flatMap(vault => vault.members)];
      const extraCount = items.length - direct.length - eligible.length;
      this.transferPreview.set({ owner, direct, vaults, items, extraCount });
      if (!vaults.length) setTimeout(() => this.transferAddressInput?.nativeElement.focus(), 100);
    } catch {
      if (generation === this.transferGeneration) {
        this.transferError.set('Could not verify ownership and all vault contents. Try again or remove wrapped items.');
      }
    }
  }

  /**
   * Prepares the UI for bulk listing of selected items
   * Filters out items that are not in escrow, then sets up the form
   */
  async listSelected(): Promise<void> {
    this.isListingBulk = true;
    this.store.dispatch(appStateActions.setSlideoutActive({ slideoutActive: true }));

    const { inEscrow, notInEscrow } = await this.checkSelected();
    this.deselected = notInEscrow;

    const formArray = this.fb.array(inEscrow.map((item: MarketItem) => this.fb.group({
      tokenId: [item.tokenId],
      hashId: [item.hashId],
      sha: [item.sha],
      listing: [item.listing],
      listPrice: [''],
    }))) as FormArray;

    this.bulkActionsForm.setControl('listingItems', formArray);
    this.selectedMarketItemsFormArray = this.bulkActionsForm.get('listingItems') as FormArray;
  }

  private custodyReview: { action: 'escrow' | 'withdraw'; wallet: WalletIntent; items: MarketItem[]; route: ActivatedRoute['snapshot'] } | null = null;
  custodyChecking = signal(false);
  custodyError = signal('');
  custodyRemoved = signal<MarketItem[]>([]);

  escrowSelected(): Promise<void> {
    return this.openCustodyReview('escrow');
  }

  withdrawSelected(): Promise<void> {
    return this.openCustodyReview('withdraw');
  }

  private async eligibleCustodyItems(action: 'escrow' | 'withdraw', items: MarketItem[], address: string) {
    const { inEscrow, notInEscrow, inVenueEscrow } = await this.checkSelected(false, items);
    if (action === 'escrow') return notInEscrow.filter(item => item.owner.toLowerCase() === address && !item.isAuctioned);
    return [
      ...inEscrow.filter(item => item.prevOwner?.toLowerCase() === address),
      ...await this.filterVenueWithdrawable(inVenueEscrow),
    ];
  }

  private showCustodyItems(action: 'escrow' | 'withdraw', items: MarketItem[]) {
    const formArray = this.fb.array(items.map(item => this.fb.group({
      hashId: [item.hashId], sha: [item.sha],
    }))) as FormArray;
    this.bulkActionsForm.setControl(action === 'escrow' ? 'escrowItems' : 'withdrawItems', formArray);
    this.selectedMarketItemsFormArray = formArray;
  }

  private async openCustodyReview(action: 'escrow' | 'withdraw') {
    if (this.custodyChecking()) return;
    this.isEscrowingBulk = action === 'escrow';
    this.isWithdrawingBulk = action === 'withdraw';
    this.custodyError.set('');
    this.custodyRemoved.set([]);
    this.deselected = [];
    this.showCustodyItems(action, []);
    this.store.dispatch(appStateActions.setSlideoutActive({ slideoutActive: true }));
    this.custodyChecking.set(true);
    const route = this.route.snapshot;
    try {
      const review = { action, wallet: this.web3Svc.captureWallet(), items: [] as MarketItem[], route };
      this.custodyReview = review;
      const selected = Object.values(this.selected).map(item => ({ ...item }));
      const items = await this.eligibleCustodyItems(action, selected, review.wallet.address);
      if (this.custodyReview !== review || this.route.snapshot !== route) return;
      this.web3Svc.assertWallet(review.wallet);
      const eligible = new Set(items.map(item => item.hashId));
      this.deselected = selected.filter(item => !eligible.has(item.hashId));
      review.items = items;
      this.showCustodyItems(action, items);
    } catch (error) {
      if (this.slideoutIsForCustody(action) && this.route.snapshot === route) {
        this.custodyReview = null;
        this.custodyError.set(txErrorMessage(error));
      }
    } finally {
      this.custodyChecking.set(false);
    }
  }

  private slideoutIsForCustody(action: 'escrow' | 'withdraw'): boolean {
    return action === 'escrow' ? this.isEscrowingBulk : this.isWithdrawingBulk;
  }

  private async verifyCustodyReview(action: 'escrow' | 'withdraw') {
    const review = this.custodyReview;
    if (review?.action !== action || !review.items.length || this.custodyChecking()) return null;
    this.custodyChecking.set(true);
    this.custodyError.set('');
    try {
      this.web3Svc.assertWallet(review.wallet);
      const eligible = await this.eligibleCustodyItems(action, review.items, review.wallet.address);
      if (this.custodyReview !== review || this.route.snapshot !== review.route) return null;
      this.web3Svc.assertWallet(review.wallet);
      const eligibleHashes = new Set(eligible.map(item => item.hashId));
      const removed = review.items.filter(item => !eligibleHashes.has(item.hashId));
      if (removed.length) {
        review.items = review.items.filter(item => eligibleHashes.has(item.hashId));
        this.custodyRemoved.update(items => [...items, ...removed]);
        this.showCustodyItems(action, review.items);
        return null;
      }
      return review;
    } catch (error) {
      if (this.custodyReview === review) {
        this.custodyReview = null;
        this.showCustodyItems(action, []);
        this.custodyError.set(txErrorMessage(error));
      }
      return null;
    } finally {
      this.custodyChecking.set(false);
    }
  }

  async submitBatchTransfer(): Promise<void> {
    const preview = this.transferPreview();
    const address = this.transferAddress.value?.trim();
    if (!preview?.items.length || !address || this.submittingTransfer()) return;
    this.submittingTransfer.set(true);
    this.transferError.set('');
    try {
      const toAddress = await this.web3Svc.verifyAddressOrEns(address);
      if (preview !== this.transferPreview()) return;
      if (!toAddress) {
        this.transferError.set('Enter a valid address or ENS name.');
        return;
      }
      const { direct, vaults, owner } = preview;
      // Each preceding transaction may have left the next vault waiting for a receipt.
      // Check its exact membership immediately before requesting its own signature.
      if (owner !== this.walletAddress()?.toLowerCase()) throw new Error('Wallet changed');
      if (direct.length) {
        const hashes = direct.map(item => item.hashId);
        if (!vaults.length) this.closeSlideout();
        if (!await this.transferHashesInBatch(hashes, toAddress)) return;
        if (vaults.length) this.removeTransferred(hashes, preview);
      }
      for (const vault of vaults) {
        if (preview !== this.transferPreview()) return;
        const members = await this.dataSvc.transferVaultMembers(vault, owner);
        if (preview !== this.transferPreview()) return;
        if (owner !== this.walletAddress()?.toLowerCase() || members.length !== vault.members.length
          || members.some((item, i) => item.hashId !== vault.members[i].hashId)) {
          throw new Error('Vault changed');
        }
        const result = await this.transferWrapper({
          ...vault, hashIds: members.map(item => item.hashId),
        }, toAddress, owner);
        if (result !== 'done') {
          if (preview === this.transferPreview()) this.closeSlideout();
          return;
        }
        this.removeTransferred(vault.selected, preview);
      }
      if (vaults.length && preview === this.transferPreview()) this.closeSlideout();
      this.clearSelectedAndClose();
    } catch {
      if (preview === this.transferPreview()) {
        this.transferPreview.set(null);
        this.transferError.set('Transfer stopped. The wallet or vault contents could not be verified. Review the selection again.');
      }
    } finally {
      this.submittingTransfer.set(false);
    }
  }

  // A rejected later signature must not put the already sent items back in the next batch.
  private removeTransferred(hashes: string[], preview: TransferPreview): void {
    if (preview !== this.transferPreview()) return;
    this.selected = { ...this.selected };
    for (const hash of hashes) delete this.selected[hash];
  }

  /** One wrapper token's transfer, with its own notification */
  private async transferWrapper(
    wrapper: { contract: string; tokenId: string; hashIds: string[] },
    toAddress: string,
    owner: string,
  ): Promise<'done' | 'failed' | 'rejected'> {
    const isBatch = wrapper.hashIds.length > 1;
    let notification: Notification = {
      id: this.utilSvc.createIdFromString('transferWrapper' + wrapper.contract + wrapper.tokenId),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'transferHash',
      hashId: wrapper.hashIds[0],
      ...(isBatch ? { hashIds: wrapper.hashIds, isBatch: true } : {}),
    };
    this.store.dispatch(upsertNotification({ notification }));

    try {
      if (!toAddress) throw new Error('Invalid address');
      const hash = await this.web3Svc.transferWrapper(wrapper.contract, wrapper.tokenId, toAddress, owner);
      if (!hash) throw new Error('Transaction failed');

      notification = { ...notification, type: 'pending', hash };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash);
      if (receipt.status !== 'success') throw new Error('Transfer reverted');
      notification = { ...notification, type: 'complete', hash: receipt.transactionHash };
      this.store.dispatch(upsertNotification({ notification }));
      return 'done';
    } catch (err: any) {
      console.log(err);
      notification = { ...notification, type: 'error', detail: err };
      this.store.dispatch(upsertNotification({ notification }));
      const rejected = err?.name === 'UserRejectedRequestError' || err?.cause?.name === 'UserRejectedRequestError';
      return rejected ? 'rejected' : 'failed';
    }
  }

  /** The ordinary items' transfer: all of them in one transaction, with one notification. True once done. */
  private async transferHashesInBatch(hashIds: string[], toAddress: string | null): Promise<boolean> {

    let notification: Notification = {
      id: this.utilSvc.createIdFromString('transferHash' + hashIds.map((hashId: string) => hashId.substring(2)).join('')),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'transferHash',
      hashId: hashIds[0],
      hashIds,
      isBatch: true,
    };

    this.store.dispatch(upsertNotification({ notification }));

    try {
      if (!toAddress) throw new Error('Invalid address');

      const hash = await this.web3Svc.batchTransferHashes(hashIds, toAddress);
      if (!hash) throw new Error('Transaction failed');

      notification = {
        ...notification,
        type: 'pending',
        hash,
      };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash!);
      if (receipt.status !== 'success') throw new Error('Transfer reverted');
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };
      this.store.dispatch(upsertNotification({ notification }));
      return true;
    } catch (err) {
      console.log(err);
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
      this.store.dispatch(upsertNotification({ notification }));
      return false;
    }
  }

  /**
   * Submits a batch listing transaction for selected items
   * Validates listing prices and executes the blockchain transaction
   */
  async submitBatchListing(): Promise<void> {
    if (!this.bulkActionsForm.value.listingItems) return;

    const newListings = this.bulkActionsForm.value.listingItems
      .filter((item: any) => item.listPrice);

    if (!newListings.length) return;

    const listings = newListings.map((item: any) => ({ hashId: item.hashId, listPrice: item.listPrice }))|| [];
    const hashIds = newListings.map((item: any) => item.hashId) || [];

    if (!hashIds?.length) return;

    let notification: Notification = {
      id: this.utilSvc.createIdFromString('offerHashForSale' + hashIds.map((hashId: string) => hashId.substring(2)).join('')),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'offerHashForSale',
      hashId: hashIds[0],
      hashIds,
      isBatch: true,
    };

    this.store.dispatch(upsertNotification({ notification }));
    this.closeSlideout();

    try {
      const hash = await this.web3Svc.batchOfferHashForSale(
        listings.map(item => item.hashId),
        listings.map(item => item.listPrice)
      );
      if (!hash) throw new Error('Transaction failed');

      notification = {
        ...notification,
        type: 'pending',
        hash,
      };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash!);
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };
      this.store.dispatch(upsertNotification({ notification }));

      this.clearSelectedAndClose();
    } catch (err) {
      console.log(err);
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
      this.store.dispatch(upsertNotification({ notification }));
    }
  }

  /**
   * Submits a batch escrow transaction for selected items
   * Transfers items to the escrow contract address
   */
  async submitBatchEscrow(): Promise<void> {
    const review = await this.verifyCustodyReview('escrow');
    if (!review || this.custodyReview !== review || this.route.snapshot !== review.route) return;
    const hashIds = review.items.map(item => item.hashId);
    const hex = `0x${hashIds.map(hash => hash.slice(2)).join('')}`;

    let notification: Notification = {
      id: this.utilSvc.createIdFromString('sendToEscrow' + hashIds.map((hashId: string) => hashId.substring(2)).join('')),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'sendToEscrow',
      hashId: hashIds[0],
      hashIds,
      isBatch: true,
    }

    this.store.dispatch(upsertNotification({ notification }));
    this.closeSlideout();

    try {
      if (!hashIds?.length || hex === '0x') throw new Error('Invalid selection');

      const hash = await this.web3Svc.transferHash(hex, this.escrowAddress, review.wallet);
      if (!hash) throw new Error('Transaction failed');

      notification = {
        ...notification,
        type: 'pending',
        hash,
      };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash);
      if (receipt.status !== 'success') throw new Error('Escrow transfer reverted');
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };
      this.store.dispatch(upsertNotification({ notification }));
      this.clearSelectedAndClose();
    } catch (err) {
      console.log(err);
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
      this.store.dispatch(upsertNotification({ notification }));
    }
  }

  /**
   * Submits a batch withdrawal transaction for selected items
   * Withdraws items from the escrow contract back to the user's wallet
   */
  async submitBatchWithdraw(): Promise<void> {
    const review = await this.verifyCustodyReview('withdraw');
    if (!review || this.custodyReview !== review || this.route.snapshot !== review.route) return;
    const venueItems = review.items.filter(item => item.owner.toLowerCase() !== this.escrowAddress.toLowerCase());
    const nativeItems = review.items.filter(item => item.owner.toLowerCase() === this.escrowAddress.toLowerCase());
    const hashIds = nativeItems.map(item => item.hashId);
    this.closeSlideout();
    if (venueItems.length && !await this.withdrawFromVenues(venueItems, review.wallet, review.route)) return;
    if (this.route.snapshot !== review.route) return;
    if (!hashIds.length) {
      this.clearSelectedAndClose();
      return;
    }

    let notification: Notification = {
      id: this.utilSvc.createIdFromString('withdrawHash' + hashIds.map((hashId: string) => hashId.substring(2)).join('')),
      timestamp: Date.now(),
      type: 'wallet',
      function: 'withdrawHash',
      hashId: hashIds[0],
      hashIds,
      isBatch: true,
    };

    this.store.dispatch(upsertNotification({ notification }));

    try {
      if (venueItems.length) {
        const eligible = await this.eligibleCustodyItems('withdraw', nativeItems, review.wallet.address);
        if (this.route.snapshot !== review.route || eligible.length !== nativeItems.length) {
          throw new Error('Withdrawal eligibility changed. Review the remaining items again.');
        }
      }

      const hash = await this.web3Svc.withdrawBatchHashes(hashIds, review.wallet);
      if (!hash) throw new Error('Transaction failed');

      notification = {
        ...notification,
        type: 'pending',
        hash,
      };
      this.store.dispatch(upsertNotification({ notification }));

      const receipt = await this.web3Svc.pollReceipt(hash!);
      if (receipt.status !== 'success') throw new Error('Withdrawal reverted');
      notification = {
        ...notification,
        type: 'complete',
        hash: receipt.transactionHash,
      };
      this.store.dispatch(upsertNotification({ notification }));
      this.clearSelectedAndClose();
    } catch (err) {
      console.log(err);
      notification = {
        ...notification,
        type: 'error',
        detail: err,
      };
      this.store.dispatch(upsertNotification({ notification }));
    }
  }

  async submitBatchBuy(): Promise<void> {
    const preview = this.buyPreview();
    if (!preview?.rows.length || this.buying()) return;
    this.buying.set(true);
    const { rows, wallet } = preview;
    const route = this.route.snapshot;
    try {
      const current = await this.eligiblePurchases(wallet.address);
      if (this.buyPreview() !== preview) return;
      this.web3Svc.assertWallet(wallet);
      if (!sameBasket(rows, current.rows)) throw new Error('The available items changed. Review the basket again.');

      // Always construct requests from the exact prices and sellers shown in the dialog.
      const groups = new Map<ExternalEscrowVenue | null, EscrowPurchaseRow[]>();
      const openSea = rows.filter(row => row.venue === 'opensea');
      for (const row of rows) {
        if (row.venue === 'opensea') continue;
        const venue = row.venue;
        if (!groups.has(venue)) groups.set(venue, []);
        groups.get(venue)!.push(row);
      }
      // With several prompts, check every venue before committing to the first one.
      // sendPurchase checks each group again just before it is sent.
      const purchaseCount = groups.size + openSea.length;
      if (purchaseCount > 1) {
        await Promise.all([...groups].map(([venue, items]) => this.web3Svc.checkPurchase(venue, items, wallet)));
      }
      if (this.buyPreview() !== preview) return;
      this.web3Svc.assertWallet(wallet);
      this.closeSlideout();
      const generationAfterClose = this.buyGeneration;
      const confirmations: Promise<boolean>[] = [];
      for (const [venue, items] of groups) {
        const hashIds = items.map(item => item.hashId);
        const fn = venue ? 'buyOnVenue' : 'buyHash';
        const sent = await this.sendBuy({
          id: this.utilSvc.createIdFromString(fn + (venue ?? '') + hashIds.map(hash => hash.substring(2)).join('')),
          timestamp: Date.now(), type: 'wallet', function: fn, venue,
          slug: items[0].slug, tokenId: items[0].tokenId,
          hashId: hashIds[0], hashIds, isBatch: items.length > 1,
        }, () => this.web3Svc.sendPurchase(venue, items, wallet));
        if (!sent) break;
        confirmations.push(sent.done);
      }
      if (openSea.length && confirmations.length === groups.size && (await Promise.all(confirmations)).every(Boolean)) {
        for (const item of openSea) {
          if (this.route.snapshot !== route || this.buyGeneration !== generationAfterClose) break;
          const sent = await this.sendBuy({
            id: this.utilSvc.createIdFromString('buyOnOpenSea' + item.vault.tokenId),
            timestamp: Date.now(), type: 'wallet', function: 'buyOnVenue', venue: 'opensea',
            slug: item.slug, tokenId: item.tokenId, hashId: item.hashId,
            hashIds: item.members.map(member => member.hashId), isBatch: item.members.length > 1,
          }, () => this.web3Svc.buyOnOpenSea({
            hashId: item.hashId, tokenId: item.vault.tokenId, seller: item.seller, price: item.price.toString(),
          }, wallet, async () => {
            const members = await this.dataSvc.transferVaultMembers(item.vault, item.seller);
            if (this.route.snapshot !== route || this.buyGeneration !== generationAfterClose
              || !sameVaultMembers(item.members, members)) throw new Error('The vault or checkout changed. Review the remaining items again.');
          }));
          if (!sent) break;
          confirmations.push(sent.done);
          if (!await sent.done) break;
          if (this.route.snapshot !== route || this.buyGeneration !== generationAfterClose
            || this.walletAddress()?.toLowerCase() !== wallet.address) break;
          this.selected = { ...this.selected };
          for (const hashId of item.vault.selected) delete this.selected[hashId];
          this.selectedChange(this.selected);
        }
      }
      const results = await Promise.all(confirmations);
      if (results.length === purchaseCount && results.every(Boolean)
        && this.buyGeneration === generationAfterClose && this.walletAddress()?.toLowerCase() === wallet.address) {
        this.clearSelectedAndClose();
      }
    } catch (error) {
      if (this.buyPreview() === preview) {
        this.buyPreview.set(null);
        this.buyError.set(txErrorMessage(error));
      }
    } finally {
      this.buying.set(false);
    }
  }

  /**
   * Sends one buy transaction and keeps its notification up to date. Returns once the transaction
   * is sent (or failed to send); `done` says whether it then went through.
   */
  private async sendBuy(notification: Notification, send: () => Promise<string | undefined>): Promise<{ done: Promise<boolean> } | null> {
    this.store.dispatch(upsertNotification({ notification }));

    const fail = (err: unknown) => {
      console.log(err);
      this.store.dispatch(upsertNotification({ notification: { ...notification, type: 'error', hash, detail: err } }));
      return false;
    };

    let hash: string | undefined;
    try {
      hash = await send();
      if (!hash) throw new Error('Transaction failed');
    } catch (err) {
      fail(err);
      return null;
    }

    this.store.dispatch(upsertNotification({ notification: { ...notification, type: 'pending', hash } }));
    const done = this.web3Svc.pollReceipt(hash).then((receipt) => {
      this.store.dispatch(upsertNotification({
        notification: { ...notification, type: 'complete', hash: receipt.transactionHash },
      }));
      return true;
    }, fail);
    return { done };
  }

  /**
   * The items another market holds that Buy Selected can buy there: listed on that market (by the
   * previous owner, which the database already checks), the market supports buying here, and not
   * the connected wallet's own listing. Items must have passed the consensus check (checkSelected):
   * EtherPhunks' contract doesn't check that the seller still has the item deposited.
   */
  async filterVenueBuyable(items: MarketItem[]): Promise<MarketItem[]> {
    const walletAddress = (await this.web3Svc.getCurrentAddress())?.toLowerCase();
    return items.filter((item: MarketItem) => {
      const escrow = getExternalEscrow(item.owner);
      return !!escrow?.canBuy
        && item.consensus === true
        && item.externalListing?.venue === escrow.venue
        && item.prevOwner?.toLowerCase() !== walletAddress;
    });
  }

  /**
   * Handles changes to the selected items collection
   * Updates the total value and available actions based on the current selection
   * @param selection - Items currently selected in the grid
   */
  selectedChange(selection: Record<string, MarketItem>): void {
    this.selected = selection;
    this.selectAll = false;
    // Tables always show the checkboxes, and the grids on hover: picking one opens the Select menu,
    // and clearing them all closes it again
    if (this.gridDisplay.isTable() || this.canHover) {
      const count = Object.keys(selection).length;
      if (count && !this.selectMultipleActive) {
        this.holdGrid();
        this.selectMultipleActive = true;
        this.selectOpenedByPick = true;
        this.filtersVisible = false;
      } else if (!count && this.selectMultipleActive) {
        this.holdGrid();
        this.selectMultipleActive = false;
        this.deselected = [];
      }
    }

    this.selectedValue = Object.values(this.selected).reduce(
      (acc: number, item: MarketItem) => acc += Number((item.listing ?? item.externalListing)?.minValue || '0'),
    0).toString();

    this.actionsState = {
      canList: false,
      canTransfer: false,
      canWithdraw: false,
      canEscrow: false,
    };

    Object.values(this.selected).forEach((item: MarketItem) => {
      // console.log({item});
      if (item.wrap) {
        // Wrapped: the holder has the wrapper token, not the item; transferring it moves the item
        if (wrapperToTransfer(item.wrap, this.walletAddress())) this.actionsState.canTransfer = true;
      } else if (item.escrowVenue) {
        // Held by another market: withdrawing it from there is the only bulk action.
        if (getExternalEscrowByVenue(item.escrowVenue)?.canWithdraw) this.actionsState.canWithdraw = true;
      } else if (item.isEscrowed) {
        this.actionsState.canWithdraw = true;
        this.actionsState.canList = true;
      } else {
        this.actionsState.canTransfer = true;
        this.actionsState.canEscrow = true;
      };
    });
    this.actionsState = { ...this.actionsState };
  }

  toggleSelectAll(): void {
    const selectAll = !this.selectAll;
    this.itemGrid?.selectAllFilteredItems(selectAll);
    this.selectAll = selectAll && Object.keys(this.selected).length > 0;
  }

  /**
   * Toggles the multiple selection mode on/off
   * Clears any existing selections when disabling multiple selection
   */
  setSelectActive() {
    this.selectMultipleActive = !this.selectMultipleActive;
    this.selectOpenedByPick = false;
    this.selectAll = false;
    if (!this.selectMultipleActive) {
      this.selected = {};
      this.deselected = [];
    }
    this.filtersVisible = false;
  }

  /**
   * Clears all selected items and closes the selection mode
   * Resets the actions state to default values
   * @param holdGrid - Off when the page itself is changing
   */
  clearSelectedAndClose(holdGrid = true) {
    if (holdGrid && this.selectMultipleActive) this.holdGrid();
    this.selectMultipleActive = false;
    this.selectAll = false;
    this.selected = {};
    this.actionsState = defaultActionState;
  }

  /**
   * Closes the slideout panel by dispatching the appropriate action
   */
  closeSlideout(): void {
    this.store.dispatch(appStateActions.setSlideoutActive({ slideoutActive: false }));
  }

  /**
   * Copies the list price from one form control to the next
   * @param index - The index of the current form control
   */
  copyToNext(index: number) {
    this.selectedMarketItemsFormArray.controls[index + 1].get('listPrice')?.setValue(
      this.selectedMarketItemsFormArray.controls[index].get('listPrice')?.value
    );
  }

  /**
   * Resets all bulk action states and form arrays
   * Called when the slideout is closed or actions are completed
   */
  resetState() {
    this.custodyReview = null;
    this.custodyRemoved.set([]);
    this.custodyError.set('');
    this.buyGeneration++;
    this.buyPreview.set(null);
    this.buyError.set('');
    this.transferGeneration++;
    this.transferPreview.set(null);
    this.transferError.set('');
    this.isListingBulk = false;
    this.isTransferingBulk = false;
    this.isEscrowingBulk = false;
    this.isWithdrawingBulk = false;
    this.isBuyingBulk = false;
    this.selectedMarketItemsFormArray = this.fb.array([]);
  }

  /**
   * Validates and categorizes selected items based on their escrow status and ownership
   * @param removeOwnedItems - Whether to filter out items owned by the current user
   * @returns Object containing arrays of items categorized by their status
   */
  async checkSelected(
    removeOwnedItems = false,
    items = Object.values(this.selected),
  ): Promise<{ notInEscrow: MarketItem[], inEscrow: MarketItem[], invalid: MarketItem[], inVenueEscrow: MarketItem[], wrapped: MarketItem[] }> {

    let selected = items;
    let invalid: MarketItem[] = [];

    if (removeOwnedItems) {
      [ selected, invalid ] = await this.filterOwnedItems(selected);
    }

    let locked: MarketItem[];
    [ selected, locked ] = await this.filterLockedItems(selected);
    invalid = [...invalid, ...locked];

    selected = await this.dataSvc.checkConsensus(Object.values(selected));

    // Items whose owner the Ethscriptions API doesn't agree on are left out of every action, not
    // just counted as ineligible
    const consensusInvalid = selected.filter((item: MarketItem) => item.consensus === false);
    invalid = [...invalid, ...consensusInvalid];
    selected = selected.filter((item: MarketItem) => item.consensus !== false);

    // Wrapped (the item sits at its vault): only its wrapper token can move it, so it's in no
    // ordinary action; Transfer sends the wrappers its holder has (see transferSelected)
    const wrapped = selected.filter((item: MarketItem) => !!item.wrap);
    invalid = [...invalid, ...wrapped];
    selected = selected.filter((item: MarketItem) => !item.wrap);

    const inEscrow = selected.filter(
      (item: MarketItem) => item.owner.toLowerCase() === environment.marketAddress.toLowerCase()
    );

    // Items another market holds for the user can only be withdrawn from that market, so they
    // are invalid for every Mingo Mart action (transfer, escrow, list, buy).
    const inVenueEscrow = selected.filter((item: MarketItem) => !!getExternalEscrow(item.owner));
    invalid = [...invalid, ...inVenueEscrow];

    const notInEscrow = selected.filter(
      (item: MarketItem) =>
        item.owner.toLowerCase() !== environment.marketAddress.toLowerCase()
        && !getExternalEscrow(item.owner)
    );

    // console.log({ notInEscrow, inEscrow, invalid });
    return { notInEscrow, inEscrow, invalid, inVenueEscrow, wrapped };
  }

  /**
   * Keeps the items another market holds for the connected wallet that can be withdrawn from
   * there right now. Etch's contract cannot check the caller, so the previous owner must match.
   */
  async filterVenueWithdrawable(items: MarketItem[]): Promise<MarketItem[]> {
    const walletAddress = (await this.web3Svc.getCurrentAddress())?.toLowerCase();
    const enabled: Record<string, boolean> = {};
    const result: MarketItem[] = [];
    for (const item of items) {
      const escrow = getExternalEscrow(item.owner);
      if (!escrow?.canWithdraw || item.prevOwner?.toLowerCase() !== walletAddress) continue;
      enabled[escrow.venue] ??= await this.web3Svc.isVenueWithdrawEnabled(escrow.venue);
      if (enabled[escrow.venue]) result.push(item);
    }
    return result;
  }

  /**
   * Withdraws items from the other markets holding them: one transaction per market when it
   * supports batches, otherwise one per item.
   */
  private async withdrawFromVenues(items: MarketItem[], wallet: WalletIntent, route: ActivatedRoute['snapshot']): Promise<boolean> {
    const byVenue = new Map<ExternalEscrowVenue, MarketItem[]>();
    for (const item of items) {
      const escrow = getExternalEscrow(item.owner);
      if (!escrow) continue;
      byVenue.set(escrow.venue, [...(byVenue.get(escrow.venue) || []), item]);
    }

    for (const [venue, venueItems] of byVenue) {
      const groups = getExternalEscrowByVenue(venue)?.canBatchWithdraw
        ? [venueItems]
        : venueItems.map((item) => [item]);

      for (const group of groups) {
        if (this.route.snapshot !== route) return false;
        const hashIds = group.map((item) => item.hashId);
        let notification: Notification = {
          id: this.utilSvc.createIdFromString('withdrawFromVenue' + venue + hashIds.map((hashId) => hashId.substring(2)).join('')),
          timestamp: Date.now(),
          type: 'wallet',
          function: 'withdrawFromVenue',
          venue,
          slug: group[0].slug,
          tokenId: group[0].tokenId,
          hashId: hashIds[0],
          hashIds,
          isBatch: hashIds.length > 1,
        };
        this.store.dispatch(upsertNotification({ notification }));

        try {
          this.web3Svc.assertWallet(wallet);
          const stillEligible = await this.eligibleCustodyItems('withdraw', group, wallet.address);
          if (this.route.snapshot !== route || stillEligible.length !== group.length) {
            throw new Error('Withdrawal eligibility changed. Review the remaining items again.');
          }
          const hash = await this.web3Svc.withdrawFromVenue(venue, hashIds, wallet);
          if (!hash) throw new Error('Transaction failed');
          notification = { ...notification, type: 'pending', hash };
          this.store.dispatch(upsertNotification({ notification }));

          const receipt = await this.web3Svc.pollReceipt(hash);
          if (receipt.status !== 'success') throw new Error('Withdrawal reverted');
          notification = { ...notification, type: 'complete', hash: receipt.transactionHash };
          this.store.dispatch(upsertNotification({ notification }));
          if (this.route.snapshot !== route) return false;
          this.selected = { ...this.selected };
          for (const hashId of hashIds) delete this.selected[hashId];
        } catch (err) {
          console.log(err);
          notification = { ...notification, type: 'error', detail: err };
          this.store.dispatch(upsertNotification({ notification }));
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Filters out items that are bridged/locked and cannot be traded
   * @param items - Array of items to filter
   * @returns Tuple containing valid and invalid items
   */
  async filterLockedItems(items: MarketItem[]): Promise<[MarketItem[], MarketItem[]]> {
    let validItems: MarketItem[] = [];
    let invalidItems: MarketItem[] = [];

    validItems = items.filter(item => !item.isBridged);
    invalidItems = items.filter(item => item.isBridged);
    return [validItems, invalidItems];
  }

  /**
   * Filters out items that are owned by the current user
   * @param items - Array of items to filter
   * @returns Tuple containing valid and invalid items
   */
  async filterOwnedItems(items: MarketItem[]): Promise<[MarketItem[], MarketItem[]]> {
    const walletAddress = (await this.web3Svc.getCurrentAddress())?.toLowerCase();
    const marketAddress = environment.marketAddress.toLowerCase();
    let validItems: MarketItem[] = [];
    let invalidItems: MarketItem[] = [];

    items.forEach(item => {
      const owner = item.owner.toLowerCase();
      if (
        (owner === marketAddress && item.prevOwner === walletAddress) ||
        owner === walletAddress
      ) {
        invalidItems.push(item);
      } else {
        validItems.push(item);
      }
    });

    return [validItems, invalidItems];
  }

  /**
   * Toggles the visibility of the filters panel
   * Disables multiple selection mode when showing filters
   */
  toggleFilters() {
    this.filtersVisible = !this.filtersVisible;
    this.selectMultipleActive = false;
  }
}
