import { Event, MarketItem } from './db';

export interface Collection {
  id: number;
  slug: string;
  name: string;
  singleName: string;
  pluralName: string;
  description: string;
  supply: number;
  active: boolean;
  isMinting: boolean;
  mintEnabled: boolean;
  hasBackgrounds: boolean;
  hasTransparentImages: boolean;
  notifications: boolean;
  standalone: boolean;

  // Optional fields
  image?: string;
  createdAt?: string;
  posterHashId?: string;
  website?: string;
  twitter?: string;
  discord?: string;
  defaultBackground?: string | null;
  mainTraits?: string[];
  attributeOrder?: string[];
  contractAddress?: string;
  type?: 'nft' | 'inscription';
  /** When the indexer last rewrote the collection's attributes file (e.g. with new ranks) */
  attributesUpdatedAt?: string | null;
  /** Where item ranks come from; 'none' means the collection has no ranks */
  rarity?: 'none' | 'openrarity' | 'metadata';
  /** Unlisted: its page works at /<slug>, but it isn't in the collection lists or on the home page */
  hidden?: boolean;
  /**
   * Set on a collection group (sub100, sub1k …): the items numbered under `under` (ethscription
   * numbers) in the collections, which are `slugs`. A page like a collection's, mixing them.
   */
  group?: { under: number; badge: string; slugs: string[] };

  // Arrays
  adminAddress?: string[];
  /** The creator's wallet, shown on the collection page ("by …"); not an admin right */
  creatorAddress?: string | null;
  /** When its first item was inscribed (shown as month and year) */
  firstInscribed?: string | null;
  ignoredTraitFilters: string[];
  ignoredTraitFiltersForCounts: string[];

  // Runtime fields
  previews?: MarketItem[];
  stats?: {
    sales: number;
    volume: number;
  };
}

/** A collection's trading numbers, for the stats bar on its page */
export interface CollectionStats {
  /** All-time volume, in ETH */
  volume: number;
  volume7d: number;
  volume30d: number;
  volume24h: number;
  sales: number;
  /** Wallets that own its items (escrowed items count for the seller, wrapped ones for the wrapper's holder) */
  owners: number;
}

/** One of a collection's biggest sales */
export interface TopSale {
  hashId: string;
  tokenId: number;
  sha: string;
  /** Its collection (a group's top sales mix collections) */
  slug?: string;
  /** On a collection group's page: its ethscription number, shown in place of the token ID */
  groupNumber?: number | null;
  /** In ETH */
  value: number;
  blockTimestamp: string;
  txHash: string;
}

export interface DataState {
  usd: number | null;
  events: Event[] | null;
  /** Events just past the loaded ones, so a bundle cut off by "View More" can be shown in full */
  eventsLookahead: Event[];
  hasMoreEvents: boolean;
  userOpenBids: MarketItem[];

  txHistory: any[] | null;
  leaderboard: any[] | null;
  collections: Collection[];
  /** The collection groups (sub100, sub1k …): pages like collections', not in the collections list */
  groups: Collection[];
  activeCollection: Collection | null;
}
