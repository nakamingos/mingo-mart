import { createSelector } from '@ngrx/store';

import { GlobalState, ChatState } from '@/models/global-state';
import { chatTabOf } from '@/utils/chat';

export const selectChatState = (state: GlobalState) => state.chatState;

export const selectChatConnected = createSelector(
  selectChatState,
  (state: ChatState) => ({ connected: state.connected, activeInboxId: state.activeInboxId })
);

export const selectChatIdentity = createSelector(
  selectChatState,
  (state: ChatState) => state.identity
);

export const selectChatTab = createSelector(
  selectChatState,
  (state: ChatState) => state.tab
);

export const selectChatSettingsOpen = createSelector(
  selectChatState,
  (state: ChatState) => state.settingsOpen
);

export const selectChat = createSelector(
  selectChatState,
  (state: ChatState) => ({ active: state.active, activeConversationId: state.activeConversationId })
);

export const selectHasAccount = createSelector(
  selectChatState,
  (state: ChatState) => state.hasAccount
);

export const selectChatSigningIn = createSelector(
  selectChatState,
  (state: ChatState) => state.signingIn
);

export const selectConversations = createSelector(
  selectChatState,
  (state: ChatState) => state.conversations
);

export const selectActiveConversation = createSelector(
  selectChatState,
  (state: ChatState) => state.activeConversation
);

export const selectNewConversationError = createSelector(
  selectChatState,
  (state: ChatState) => state.newConversationError
);

export const selectUnreadConversations = createSelector(
  selectChatState,
  (state: ChatState) => state.unreadConversations
);

/** Unread messages in accepted chats: requests and blocked people don't count */
export const selectUnreadCount = createSelector(
  selectConversations,
  selectUnreadConversations,
  (conversations, unread) => (conversations ?? [])
    .filter((conversation) => chatTabOf(conversation) === 'messages')
    .reduce((total, { id }) => total + (unread?.[id] ?? 0), 0)
);
