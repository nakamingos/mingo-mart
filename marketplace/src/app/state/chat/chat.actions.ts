import { createAction, props } from '@ngrx/store';
import { NormalizedConversation, NormalizedConversationWithMessages } from '@/models/chat';
import { UnreadConversations } from '@/models/global-state';

export const setChat = createAction(
  '[Chat] Set Chat Active',
  props<{ active: boolean, activeConversationId?: string | null }>()
);

export const setChatConnected = createAction(
  '[Chat] Set Chat Connected',
  props<{ connected: boolean, activeInboxId: string | undefined }>()
);

/** Signed out of the previous wallet's inbox: its chats go */
export const resetChatSession = createAction('[Chat] Reset Chat Session');

/** Signing in on its own with what this browser has (no wallet signature) */
export const setChatSigningIn = createAction(
  '[Chat] Set Chat Signing In',
  props<{ signingIn: boolean }>()
);

export const setHasAccount = createAction(
  '[Chat] Has Account',
  props<{ hasAccount: boolean }>()
);

export const setConversations = createAction(
  '[Chat] Set Conversations',
  props<{ conversations: NormalizedConversation[] }>()
);

export const setActiveConversation = createAction(
  '[Chat] Set Active Conversation',
  props<{ conversation: NormalizedConversationWithMessages | null }>()
);

export const setCreateConversationWithAddress = createAction(
  '[Chat] Set Create Conversation With Address',
  props<{ address: string }>()
);

export const setNewConversationError = createAction(
  '[Chat] Set New Conversation Error',
  props<{ error: string | null }>()
);

export const setUnreadConversations = createAction(
  '[Chat] Set Unread Conversations',
  props<{ unreadConversations: UnreadConversations }>()
);

export const clearUnreadForConversation = createAction(
  '[Chat] Clear Unread For Conversation',
  props<{ conversationId: string }>()
);
