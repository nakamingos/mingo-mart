import { Event } from '@/models/db';

/**
 * What an event was: from a wallet's side (fetch_wallet_activity's kinds), or on a collection's
 * pages, with no sides, bought and transfer in place of sold, sent and received
 * (fetch_collection_activity's). Escrow: into a market's escrow; withdrawn: back out of it unsold.
 */
export type WalletEventKind =
  | 'bought'
  | 'sold'
  | 'sent'
  | 'received'
  | 'transfer'
  | 'offered'
  | 'offer-withdrawn'
  | 'escrow'
  | 'withdrawn'
  | 'created'
  | 'auction'
  | 'wrapped'
  | 'unwrapped';

export interface WalletEvent extends Event {
  kind: WalletEventKind;
}

/** One of the Filter menu's options, with the kinds it shows */
export interface WalletActivityFilter {
  label: string;
  kinds: WalletEventKind[];
}

/** Into a market's escrow, and back out of it unsold */
const ESCROW_FILTER: WalletActivityFilter = { label: 'Escrow', kinds: ['escrow', 'withdrawn'] };

/** An Owned page's Filter menu: none picked is all of them */
export const WALLET_ACTIVITY_FILTERS: WalletActivityFilter[] = [
  { label: 'Bought', kinds: ['bought'] },
  { label: 'Sold', kinds: ['sold'] },
  { label: 'Sent', kinds: ['sent'] },
  { label: 'Received', kinds: ['received'] },
  { label: 'Offered', kinds: ['offered'] },
  { label: 'Offer Withdrawn', kinds: ['offer-withdrawn'] },
  ESCROW_FILTER,
  { label: 'Created', kinds: ['created'] },
  { label: 'Auctions', kinds: ['auction'] },
  { label: 'Wrapped', kinds: ['wrapped'] },
  { label: 'Unwrapped', kinds: ['unwrapped'] },
];

/** A collection's Filter menu: each one shows while it's picked */
export const COLLECTION_ACTIVITY_FILTERS: WalletActivityFilter[] = [
  { label: 'Bought', kinds: ['bought'] },
  { label: 'Offered', kinds: ['offered'] },
  { label: 'Offer Withdrawn', kinds: ['offer-withdrawn'] },
  { label: 'Transfer', kinds: ['transfer'] },
  { label: 'Auctions', kinds: ['auction'] },
  { label: 'Created', kinds: ['created'] },
  { label: 'Wrapped', kinds: ['wrapped'] },
  { label: 'Unwrapped', kinds: ['unwrapped'] },
  ESCROW_FILTER,
];

/** What it starts on: everything but moves in and out of escrow, mostly half of a listing */
export const COLLECTION_ACTIVITY_DEFAULT = COLLECTION_ACTIVITY_FILTERS.filter((filter) => filter !== ESCROW_FILTER);
