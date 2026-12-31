import { formatEther, parseEther, zeroAddress } from 'viem';
import type { Auction, MarketItem } from '../models/db';
import type { ExternalEscrowVenue } from '../constants/escrow-venues';
import type { OpenSeaPurchaseRow } from './opensea-purchase';
import type { VaultMember } from './vault-transfer';

// Only primitive values cross the checkout boundary. Later store updates cannot
// change the seller, venue or value behind a row that has already been shown.
export function purchaseRow(item: MarketItem, external: boolean) {
  const listing = external ? item.externalListing : item.listing;
  const seller = item.prevOwner?.toLowerCase();
  if (!seller || !listing || (listing.listedBy && listing.listedBy.toLowerCase() !== seller)) {
    throw new Error('This listing has changed. Refresh and review your purchase.');
  }
  const price = BigInt(listing.minValue);
  return {
    hashId: item.hashId, slug: item.slug, tokenId: item.tokenId, groupNumber: item.groupNumber, sha: item.sha,
    seller, owner: item.owner.toLowerCase(), venue: external ? item.externalListing!.venue as ExternalEscrowVenue : null,
    price, eth: formatEther(price),
  };
}

export type EscrowPurchaseRow = ReturnType<typeof purchaseRow>;
export type PurchaseRow = EscrowPurchaseRow | OpenSeaPurchaseRow;

export function sameVaultMembers(reviewed: VaultMember[], current: VaultMember[]): boolean {
  const hashes = new Set(current.map(member => member.hashId));
  return reviewed.length === current.length && reviewed.every(member => hashes.delete(member.hashId));
}

export function sameBasket(reviewed: PurchaseRow[], current: PurchaseRow[]): boolean {
  if (!reviewed.length || reviewed.length !== current.length) return false;
  const byHash = new Map(current.map(item => [item.hashId, item]));
  return reviewed.every(row => {
    const next = byHash.get(row.hashId);
    if (!byHash.delete(row.hashId) || next?.owner !== row.owner || next.seller !== row.seller
      || next.venue !== row.venue || next.price !== row.price) return false;
    return row.venue !== 'opensea' || (next.venue === 'opensea'
      && row.vault.contract === next.vault.contract && row.vault.tokenId === next.vault.tokenId
      && row.vault.selected.length === next.vault.selected.length
      && row.vault.selected.every(hash => next.vault.selected.includes(hash))
      && sameVaultMembers(row.members, next.members));
  });
}

export function checkMarketOffer(
  row: Pick<PurchaseRow, 'seller' | 'hashId' | 'price'>,
  offer: { stored: boolean; 0: boolean; 1: string; 2: string; 3: bigint; 4: string } | undefined,
  buyer: string,
) {
  if (!offer?.stored || !offer[0] || offer[1].toLowerCase() !== row.hashId.toLowerCase()
    || offer[2].toLowerCase() !== row.seller || offer[3] !== row.price
    || row.seller === buyer || (offer[4] !== zeroAddress && offer[4].toLowerCase() !== buyer)) {
    throw new Error('This listing has changed or is unavailable. Refresh and review your purchase.');
  }
}

export function sameAuction(shown: Auction, current: Auction | null): boolean {
  return !!current && !shown.settled && !current.settled && !!shown.prevOwner
    && shown.auctionId === current.auctionId && shown.hashId.toLowerCase() === current.hashId.toLowerCase()
    && shown.prevOwner.toLowerCase() === current.prevOwner?.toLowerCase()
    && shown.bidder?.toLowerCase() === current.bidder?.toLowerCase() && shown.amount === current.amount
    && shown.endTime === current.endTime && shown.reservePrice === current.reservePrice
    && shown.minBidIncrementPercentage === current.minBidIncrementPercentage;
}

export function bidWei(input: string): bigint {
  // parseEther rounds excess digits. Never let that change a bid.
  if (!/^(?:\d+\.?\d{0,18}|\.\d{1,18})$/.test(input.trim())) throw new Error('Enter a valid ETH amount (up to 18 decimal places).');
  return parseEther(input.trim());
}

export class ConfirmationUnknown extends Error {
  override name = 'ConfirmationUnknown';
  constructor() {
    super('Confirmation unavailable. Check this transaction in the explorer before retrying.');
  }
}

export function requireSuccess(
  hash: string, receipt: { status: string; transactionHash: string },
  replacement?: { reason: string; hash: string },
) {
  if (replacement && replacement.reason !== 'repriced') {
    throw new Error(replacement.reason === 'cancelled' ? 'Transaction cancelled.' : 'A different transaction replaced this one.');
  }
  if (receipt.transactionHash.toLowerCase() !== (replacement?.hash ?? hash).toLowerCase()) {
    throw new ConfirmationUnknown();
  }
  if (receipt.status !== 'success') throw new Error('Transaction reverted on-chain.');
}
