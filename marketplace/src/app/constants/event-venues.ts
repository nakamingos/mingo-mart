import memescribeLogo from '../../assets/venues/memescribe.svg?url';

import { EventVenue } from '@/models/global-state';

export const eventVenueLabels: Record<EventVenue, string> = {
  'native-ethscriptions': 'Ethscriptions',
  'mingomart-market': 'Mingo Mart',
  'mingomart-auction': 'Mingo Mart Auctions',
  'etherphunks-market': 'EtherPhunks',
  'floored-market': 'Floored',
  'ethscriptions-market': 'Ethscriptions.com',
  'etch-market': 'Etch',
  'ordex-market': 'Ordex',
  'memescribe-market': 'MemeScribe',
  'emblem-vault': 'Emblem Vault',
  opensea: 'OpenSea',
  blur: 'Blur',
};

const eventVenueLogos: Partial<Record<EventVenue, string>> = {
  'native-ethscriptions': '/venues/ethscriptions.svg',
  'etherphunks-market': '/venues/etherphunks.svg',
  'floored-market': '/venues/floored.svg',
  'ethscriptions-market': '/venues/ethscriptions.svg',
  'etch-market': '/venues/etch.svg',
  'ordex-market': '/venues/ordex.svg',
  'memescribe-market': memescribeLogo,
  'emblem-vault': '/venues/emblem.svg',
  opensea: '/venues/opensea.svg',
  blur: '/venues/blur.svg',
};

/** Emblem's ethscriptions wrapper (an ERC-721): OpenSea's "ethscriptions" collection */
export const EMBLEM_VAULT_WRAPPER_ADDRESS = '0x8c3c0274c33f263f0a55d129cfc8eaa3667a9e8b';

/**
 * A wrapped item's wrapper token, when `wallet` holds it: what transferring the item transfers (the
 * wrapper, and every item in it). Null when it isn't wrapped, or the wallet isn't its holder.
 */
export function wrapperToTransfer(
  wrap: { venue: EventVenue; owner: string | null; tokenId?: string; contract?: string } | null | undefined,
  wallet: string | null | undefined,
): { contract: string; tokenId: string } | null {
  if (!wrap?.tokenId || !wrap.owner || !wallet || wrap.owner.toLowerCase() !== wallet.toLowerCase()) return null;
  const contract = wrap.contract ?? (wrap.venue === 'emblem-vault' ? EMBLEM_VAULT_WRAPPER_ADDRESS : null);
  return contract ? { contract, tokenId: wrap.tokenId } : null;
}

/** Where the holder of an Emblem vault (wrapper token) can unwrap it, on Emblem's site */
export function getEmblemUnwrapUrl(wrapperTokenId: string): string {
  return `https://emblemvault.ai/wrap/lookup?vault=${wrapperTokenId}`;
}

/** An Emblem wrapper token's page on OpenSea */
export function getOpenSeaItemUrl(wrapperTokenId: string): string {
  return `https://opensea.io/item/ethereum/${EMBLEM_VAULT_WRAPPER_ADDRESS}/${wrapperTokenId}`;
}

export function getEventVenueLabel(venue?: EventVenue | null): string | null {
  if (!venue) return null;
  return eventVenueLabels[venue] || null;
}

export function getEventVenueLogo(venue?: EventVenue | null): string | null {
  if (!venue) return null;
  return eventVenueLogos[venue] || null;
}

/**
 * Mingo Mart's own logo. Not in eventVenueLogos: Recent Activity shows no logo on Mingo Mart's
 * events. Transaction History and addresses use it (getVenueLogoWithMingoMart).
 */
const MINGO_MART_LOGO = '/venues/mingomart.svg';

/** A venue's logo, Mingo Mart's own included */
export function getVenueLogoWithMingoMart(venue?: EventVenue | null): string | null {
  if (venue === 'mingomart-market' || venue === 'mingomart-auction') return MINGO_MART_LOGO;
  return getEventVenueLogo(venue);
}
