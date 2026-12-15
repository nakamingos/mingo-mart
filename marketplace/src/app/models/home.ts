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
}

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

/** Everything the home page shows (fetch_home) */
export interface HomeData {
  collections: HomeCollection[];
  recentSales: HomeSale[];
  topSales: Record<HomeRange, HomeSale[]>;
  auctions: HomeAuction[];
  /** The 21 newest, newest first */
  inscriptions: HomeInscription[];
}
