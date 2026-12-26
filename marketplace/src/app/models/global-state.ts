import { LogItem } from '@/services/socket.service';
import { DataState } from './data.state';
import { MarketState } from './market.state';
import { AdminAuthState } from './admin-auth.state';

import { Theme } from './theme';
import { ChatIdentity, ChatTab, NormalizedConversation, NormalizedConversationWithMessages } from './chat';

export interface GlobalState {
  appState: AppState;
  dataState: DataState;
  marketState: MarketState;
  notificationState: NotificationState;
  chatState: ChatState;
  modalState: ModalState;
  indexerLogsState: IndexerLogsState;
  adminAuthState: AdminAuthState;
}

export interface IndexerLogsState {
  logsActive: boolean;
  logs: LogItem[];
}

export interface ModalState {
  activeModals: {
    [key: string]: {
      isOpen: boolean;
      config?: {
        width?: number;
        height?: number;
        position?: 'center' | 'right' | 'left';
      } | null;
    }
  };
}

export interface AppState {
  walletAddress: string | undefined;
  connected: boolean;
  hasWithdrawal: number;
  isBanned: boolean;
  userPoints: number;
  activeMultiplier: number;
  theme: Theme;

  isMobile: boolean;
  isBrowserActive: boolean;
  menuActive: boolean;
  activeMenuNav: 'main' | 'leaderboard' | 'curated' | 'connect' | 'profile';
  slideoutActive: boolean;

  /** Recent Activity's kinds of event; none means all */
  eventTypeFilter: EventType[];
  eventPage: number;

  scrollPositions: { [navigationId: number]: number };

  currentBlock: number;
  indexerBlock: number;
  blocksBehind: number;

  cooldowns: Cooldowns;

  searchHistory: HistoryItem[];
  searchHistoryActive: boolean;
  isSearchResult: boolean;

  collectionsMenuActive: boolean;

  config: GlobalConfig;

  linkedAccounts: LinkedAccount[];

  advancedMode: boolean;

  logsActive: boolean;
  logs: LogItem[];
}

export interface LinkedAccount {
  address: string;
}

export interface GlobalConfig {
  network: number | null;
  maintenance: boolean;
  auctions: boolean;
  chat: boolean;
  comments: boolean;
  defaultCollection: string | null;
};

export interface ChatState {
  signingIn: boolean;
  active: boolean;
  activeConversationId: string | null;

  connected: boolean;
  activeInboxId: string | undefined;
  /** Who's signed in to chat: the wallet, or this browser's burner */
  identity: ChatIdentity | null;

  hasAccount: boolean;

  tab: ChatTab;
  settingsOpen: boolean;

  conversations: NormalizedConversation[] | null;
  activeConversation: NormalizedConversationWithMessages | null;

  /** Why the last new conversation couldn't be started */
  newConversationError: string | null;

  unreadConversations: UnreadConversations | null;
}

// Object-based structure for easier updates by conversation ID
export interface UnreadConversations {
  [conversationId: string]: number; // conversationId -> unread message count
}

// Legacy interface - keeping for reference if needed during migration
export interface UnreadConversation {
  id: string;
  unreadMessages: number;
}

export interface HistoryItem { type: string; value: string };

export interface Cooldowns {
  [hashId: string]: number;
}

export interface NotificationState {
  notifications: Notification[];
  notifHoverState: { [notificationId: string]: boolean };
}

export interface Notification {
  id: string;
  timestamp: number;

  type: 'wallet' | 'pending' | 'complete' | 'error' | 'event' | 'chat';
  function: TxFunction;

  sha?: string;
  hashId?: string;
  chatAddress?: string;
  conversationId?: string;
  slug?: string;
  tokenId?: number | null;

  isBatch?: boolean;
  hashIds?: string[];

  isNotification?: boolean;
  dismissed?: boolean;

  hash?: string | null;
  detail?: any;
  value?: number | null;

  /** The other market an action was sent to (withdrawFromVenue, buyOnVenue, claimVenueProceeds). */
  venue?: EventVenue | null;
}

export type TxFunction =
  | 'sendToEscrow'
  | 'hashNoLongerForSale'
  | 'offerHashForSale'
  | 'withdrawBidForHash'
  | 'acceptBidForHash'
  | 'buyHash'
  | 'enterBidForHash'
  | 'transferHash'
  | 'withdrawHash'
  | 'purchased'
  | 'chatMessage'
  | 'bridgeOut'
  | 'bridgeIn'
  | 'mint'
  | 'tic'
  | 'ticDelete'
  | 'profile'
  | 'sendToAuction'
  | 'createBid'
  | 'settleAuction'
  | 'withdrawFromVenue'
  | 'buyOnVenue'
  | 'claimVenueProceeds'
  | 'clearStaleDeposit';

export interface TraitFilter {
  [key: string]: string | string[] | null;
}

export interface TxFilterItem {
  label: string;
  value: EventType;
  /** The kinds of event it shows, when it's more than its value (Auctions) */
  types?: EventType[];
}

export type EventType =
  | 'All'
  | 'created'
  | 'transfer'
  | 'escrow'
  | 'wrapped'
  | 'unwrapped'
  | 'HashOffered'
  | 'HashBidEntered'
  | 'HashBidWithdrawn'
  | 'HashBought'
  | 'HashNoLongerForSale'
  | 'bridgeOut'
  | 'bridgeIn'
  | 'AuctionCreated'
  | 'AuctionBid'
  | 'AuctionExtended'
  | 'AuctionSettled';

export type EventVenue =
  | 'native-ethscriptions'
  | 'mingomart-market'
  | 'mingomart-auction'
  | 'etherphunks-market'
  | 'floored-market'
  | 'ethscriptions-market'
  | 'etch-market'
  | 'ordex-market'
  | 'memescribe-market'
  | 'emblem-vault'
  | 'opensea'
  | 'blur';
