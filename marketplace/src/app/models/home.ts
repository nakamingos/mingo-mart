/** The home page's time ranges (the collections table, heatmap and Top Sales tab) */
export type HomeRange = '24h' | '7d' | '30d' | 'all';

export const HOME_RANGES: { key: HomeRange; label: string }[] = [
  { key: '24h', label: '24H' },
  { key: '7d', label: '7D' },
  { key: '30d', label: '30D' },
  { key: 'all', label: 'All' },
];

/** A sale on the home page. Values are in ETH. */
export interface HomeSale {
  hashId: string;
  tokenId: number;
  sha: string;
  slug: string;
  value: number;
  blockTimestamp: string;
  txHash?: string;
  from?: string;
  to?: string;
  /** On the Live tab: the kind of event (HashBought, HashOffered, transfer, AuctionCreated, ...) */
  type?: string;
  venue?: string | null;
}

/** What the Live tab can show; none picked shows all of them */
export type HomeActivityKind = 'sold' | 'offered' | 'transfer' | 'auction';

export const HOME_ACTIVITY_KINDS: { key: HomeActivityKind; label: string }[] = [
  { key: 'sold', label: 'Sold' },
  { key: 'offered', label: 'Offered' },
  { key: 'transfer', label: 'Transferred' },
  { key: 'auction', label: 'Auction' },
];

export interface HomeCollectionRange {
  volume: number;
  sales: number;
  topSale: Pick<HomeSale, 'hashId' | 'tokenId' | 'sha' | 'value'> | null;
}

/** A collection's numbers for the collections table, heatmap and banner strip */
export interface HomeCollection {
  slug: string;
  /** Items for sale (as in its For Sale grid) */
  listed: number;
  /** Lowest price, bundles left out; null when nothing's for sale */
  floor: number | null;
  /**
   * The floor 24 hours, 7 days and 30 days ago (from hourly records; the first month's rebuilt from
   * listing events), null when nothing was for sale then or it isn't known
   */
  floorThen?: Partial<Record<Exclude<HomeRange, 'all'>, number | null>>;
  ranges: Record<HomeRange, HomeCollectionRange>;
  /** Its 12 latest sales, newest first (the faded row in the table) */
  recentSales: { hashId: string; sha: string }[];
}

/** An unsettled auction. Amounts are in wei. */
export interface HomeAuction {
  auctionId: number;
  hashId: string;
  tokenId: number;
  sha: string;
  slug: string;
  amount: string;
  reservePrice: string | null;
  startTime: string | null;
  endTime: string | null;
  settled: boolean;
  minBidIncrementPercentage: number;
  bids: number;
}

/** An item in one of the collections, as it was inscribed: `from` made it, `to` first owned it */
export interface HomeInscription {
  hashId: string;
  tokenId: number;
  sha: string;
  slug: string;
  blockTimestamp: string;
  txHash: string;
  from: string;
  to: string;
}

/**
 * The newest pictures and texts inscribed outside the collections (the relay's
 * /inscriptions/recent, from Floored's API, token mints and JSON left out), shown in the
 * Inscriptions tab with the collections' own
 */
export interface OutsideInscription {
  hashId: string;
  /** Its ethscription number */
  number: number | null;
  blockTimestamp: string;
  /** Who inscribed it, and who it went to */
  from: string;
  to: string;
  mimetype: string;
  /** A text ethscription's text (its start); pictures load from ethscriptions.com */
  text?: string;
}

/**
 * The collections' items numbered under `under` (ethscription numbers: 100, 1,000, 10,000,
 * 100,000): how many are for sale, and the lowest price (in ETH, bundles left out; null when
 * nothing's for sale)
 */
export interface HomeEarlyGroup {
  /** Its page (/sub100 …) */
  slug: string;
  under: number;
  listed: number;
  floor: number | null;
}

/** Everything the home page shows (fetch_home) */
export interface HomeData {
  collections: HomeCollection[];
  recentSales: HomeSale[];
  topSales: Record<HomeRange, HomeSale[]>;
  auctions: HomeAuction[];
  /** The 21 newest, newest first */
  inscriptions: HomeInscription[];
  /** Under 100, 1,000, 10,000 and 100,000, each including the ones under it (mainnet only) */
  early?: HomeEarlyGroup[];
}
