import { createAction, props } from '@ngrx/store';
import { ChatIdentity, ChatTab, NormalizedConversation, NormalizedConversationWithMessages } from '@/models/chat';
import { UnreadConversations } from '@/models/global-state';

export const setChat = createAction(
  '[Chat] Set Chat Active',
  props<{ active: boolean, activeConversationId?: string | null }>()
);

export const setChatConnected = createAction(
  '[Chat] Set Chat Connected',
  props<{ connected: boolean, activeInboxId: string | undefined, identity: ChatIdentity }>()
);

/** Signed out of the previous wallet's (or the burner's) inbox: its chats go */
export const resetChatSession = createAction('[Chat] Reset Chat Session');

/** Signs out, and stays signed out until the user signs in again; optionally deleting the burner */
export const signOutOfChat = createAction(
  '[Chat] Sign Out',
  props<{ deleteBurner?: boolean }>()
);

export const setChatSettingsOpen = createAction(
  '[Chat] Set Settings Open',
  props<{ open: boolean }>()
);

export const setChatTab = createAction(
  '[Chat] Set Tab',
  props<{ tab: ChatTab }>()
);

/** Signing in on its own with what this browser has (no signature) */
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
