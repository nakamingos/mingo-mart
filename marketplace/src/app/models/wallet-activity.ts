import { Event } from '@/models/db';

/**
 * What an event was from a wallet's side (fetch_wallet_activity's kinds). Escrow: into a market's
 * escrow; withdrawn: back out of it unsold.
 */
export type WalletEventKind =
  | 'bought'
  | 'sold'
  | 'sent'
  | 'received'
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
