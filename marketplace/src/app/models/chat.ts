import type { ConsentState } from '@xmtp/browser-sdk';

/** Who's chatting: the connected wallet, or a burner (a key made for chat and kept in this browser) */
export interface ChatIdentity {
  address: `0x${string}`;
  kind: 'wallet' | 'burner';
}

/** Which of them this browser signs in to on its own */
export type ChatMode = 'wallet' | 'burner' | 'signed-out';

export type ChatTab = 'messages' | 'requests' | 'blocked';

/**
 * A picture (or other file) in a message. Only what describes it: its bytes stay in ChatService
 * (see loadAttachment), out of the store.
 */
export interface ChatAttachment {
  key: string;
  filename?: string;
  /** Unknown until it's fetched, for a remote one */
  mimeType?: string;
  /**
   * The site a remote one is fetched from: its host sees who asks for it. None if the picture came
   * inside the message.
   */
  remoteHost?: string;
}

export interface ChatReaction {
  emoji: string;
  inboxIds: string[];
}

/** The message a reply answers */
export interface ChatQuote {
  id: string;
  /** None if this browser doesn't have the message */
  senderInboxId?: string;
  text: string;
}

/**
 * How this browser came to have a chat: you started it here, the other person started it, or it was
 * let into one that was already going (each browser is a device of its own to XMTP)
 */
export type ChatStart = 'you' | 'them' | 'joined';

export interface NormalizedMessage {
  id: string;
  /** What it says; for a picture, what a preview calls it */
  content: string;
  kind: 'text' | 'attachment' | 'system';
  attachments?: ChatAttachment[];
  quote?: ChatQuote;
  start?: ChatStart;
  reactions: ChatReaction[];
  timestamp: Date;
  senderInboxId: string;
  self: boolean;
  conversationId: string;
}

/** Something new in any chat: a message, or a reaction to one */
export type ChatEvent = {
  conversationId: string;
  /** The chat's other person (its inbox), whichever of their DMs it's in */
  peerInboxId?: string;
  peerAddress?: string;
  consentState: ConsentState;
  self: boolean;
} & (
  | { type: 'message', message: NormalizedMessage }
  | { type: 'reaction', messageId: string, inboxId: string, emoji: string, added: boolean }
);

export type ViewType = 'conversations' | 'conversation' | 'settings' | 'login' | 'disabled';

export interface NormalizedConversation {
  id: string;
  timestamp: Date;
  peerInboxId: string;
  peerAddress: string;
  consentState: ConsentState;
  latestMessageContent: string;
  /** Nobody has written in it yet */
  empty: boolean;
  unreadCount?: number;
}

export interface NormalizedConversationWithMessages extends NormalizedConversation {
  messages: NormalizedMessage[];
}

export interface LinkedAccount {
  address: string;
}
