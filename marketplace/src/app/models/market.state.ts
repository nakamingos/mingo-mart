import { MarketItem } from './db';
import { TraitFilter } from './global-state';
import { SortOption } from './sorts.model';

export interface MarketState {
  marketType: MarketType | null;
  /** null on pages outside every collection: wallet pages, and items not in one */
  marketSlug: string | null;

  marketData: MarketItem[];
  owned: MarketItem[];
  listings: MarketItem[];
  bids: MarketItem[];
  all: MarketItem[];
  auctions: MarketItem[];
  activeMarketRouteData: {
    data: MarketItem[];
    total: number;
    /** False until results for the current collection and filters arrive (an empty grid means "loading" until then) */
    loaded?: boolean;
  };
  pagination: PaginationState;

  selectedMarketItems: MarketItem[];

  activeSort: SortOption;
  activeTraitFilters: TraitFilter | null;
}

export type MarketType = 'listings' | 'owned' | 'all' | 'activity' | 'auctions';

export interface PaginationState {
  fromIndex: number;
  toIndex: number;
};
