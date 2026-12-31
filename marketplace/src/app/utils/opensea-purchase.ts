import { formatEther, zeroAddress } from 'viem';
import type { MarketItem } from '../models/db';
import type { VaultMember, VaultSelection } from './vault-transfer';

export interface OpenSeaListingRow {
  hashId: string;
  owner: string;
  wrapped_ethscriptions: {
    wrapperContract: string;
    wrapperTokenId: string;
    vaultAddress: string;
    wrappedOwner: string;
  }[];
  listings: { minValue: string; listedBy: string }[];
}

export interface OpenSeaPurchase {
  venue: 'opensea';
  hashId: string;
  slug: string;
  tokenId: number;
  groupNumber?: number | null;
  sha: string;
  owner: string;
  seller: string;
  price: bigint;
  eth: string;
  vault: VaultSelection;
}

export type OpenSeaPurchaseRow = OpenSeaPurchase & { members: VaultMember[] };

export function openSeaPurchases(
  selected: MarketItem[], current: OpenSeaListingRow[], buyer: string, wrapperContract: string,
): OpenSeaPurchase[] {
  const byHash = new Map(current.map(item => [item.hashId, item]));
  const vaults = new Map<string, OpenSeaPurchase>();
  for (const item of selected) {
    const shown = item.externalListing;
    const row = byHash.get(item.hashId);
    const listing = row?.listings[0];
    const wraps = row?.wrapped_ethscriptions.filter(wrap =>
      wrap.wrapperContract === wrapperContract && wrap.vaultAddress === row.owner,
    );
    const wrap = wraps?.length === 1 ? wraps[0] : undefined;
    if (item.isBridged || item.listing || shown?.venue !== 'opensea' || !row || !listing || !wrap
      || row.owner !== item.owner.toLowerCase() || !wrap.wrapperTokenId
      || (item.wrap?.tokenId && item.wrap.tokenId !== wrap.wrapperTokenId)
      || listing.listedBy !== wrap.wrappedOwner || listing.listedBy === buyer || listing.listedBy === zeroAddress
      || (shown.listedBy && shown.listedBy.toLowerCase() !== listing.listedBy)
      || String(shown.minValue) !== String(listing.minValue)) continue;

    const price = BigInt(listing.minValue);
    if (price <= 0n) continue;
    const existing = vaults.get(wrap.wrapperTokenId);
    if (existing) {
      if (existing.seller !== listing.listedBy || existing.price !== price || existing.owner !== row.owner) {
        throw new Error('Listings for the same vault disagree. Review your selection again.');
      }
      existing.vault.selected.push(item.hashId);
      continue;
    }
    vaults.set(wrap.wrapperTokenId, {
      venue: 'opensea', hashId: item.hashId, slug: item.slug, tokenId: item.tokenId, groupNumber: item.groupNumber,
      sha: item.sha, owner: row.owner, seller: listing.listedBy, price, eth: formatEther(price),
      vault: { contract: wrapperContract, tokenId: wrap.wrapperTokenId, selected: [item.hashId] },
    });
  }
  return [...vaults.values()];
}
