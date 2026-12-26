import { ChatState } from '@/models/global-state';
import { Action, ActionReducer, createReducer, on } from '@ngrx/store';

import * as actions from './chat.actions';

export const initialState: ChatState = {
  connected: false,
  activeInboxId: undefined,
  identity: null,

  active: false,
  activeConversationId: null,

  activeConversation: null,

  hasAccount: false,
  signingIn: false,
  conversations: null,
  tab: 'messages',
  settingsOpen: false,

  newConversationError: null,

  unreadConversations: null,
};

export const chatReducer: ActionReducer<ChatState, Action> = createReducer(
  initialState,
  on(actions.setChatConnected, (state, { connected, activeInboxId, identity }) => {
    return { ...state, connected, activeInboxId, identity, newConversationError: null };
  }),
  on(actions.setChat, (state, { active, activeConversationId }) => {
    return { ...state, active, activeConversationId: activeConversationId ?? null, settingsOpen: false, newConversationError: null };
  }),
  on(actions.resetChatSession, (state) => {
    return { ...initialState, active: state.active };
  }),
  on(actions.setChatSettingsOpen, (state, { open }) => {
    return { ...state, settingsOpen: open, newConversationError: null };
  }),
  on(actions.setChatTab, (state, { tab }) => {
    return { ...state, tab, newConversationError: null };
  }),
  on(actions.setChatSigningIn, (state, { signingIn }) => {
    return { ...state, signingIn };
  }),
  on(actions.setHasAccount, (state, { hasAccount }) => {
    return { ...state, hasAccount };
  }),
  on(actions.setConversations, (state, { conversations }) => {
    return { ...state, conversations };
  }),
  on(actions.setActiveConversation, (state, { conversation }) => {
    return {
      ...state,
      activeConversation: conversation
    };
  }),
  on(actions.setCreateConversationWithAddress, (state) => {
    return { ...state, newConversationError: null };
  }),
  on(actions.setNewConversationError, (state, { error }) => {
    return { ...state, newConversationError: error };
  }),
  on(actions.setUnreadConversations, (state, { unreadConversations }) => {
    return { ...state, unreadConversations };
  }),
  on(actions.clearUnreadForConversation, (state, { conversationId }) => {
    if (!state.unreadConversations?.[conversationId]) return state;
    const { [conversationId]: removed, ...remainingUnread } = state.unreadConversations;
    return { ...state, unreadConversations: remainingUnread };
  }),
);
