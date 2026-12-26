import { ConsentState } from '@xmtp/browser-sdk';

import type { ChatReaction, ChatTab, NormalizedConversation } from '@/models/chat';

/** Where a chat is listed, or null for an empty one someone else opened: nothing to accept yet */
export function chatTabOf(conversation: Pick<NormalizedConversation, 'consentState' | 'empty'>): ChatTab | null {
  if (conversation.consentState === ConsentState.Allowed) return 'messages';
  if (conversation.consentState === ConsentState.Denied) return 'blocked';
  return conversation.empty ? null : 'requests';
}

/** Someone's reaction added to a message's, or taken off. Doing either twice changes nothing. */
export function applyReaction(reactions: ChatReaction[], inboxId: string, emoji: string, added: boolean): ChatReaction[] {
  const existing = reactions.find((reaction) => reaction.emoji === emoji);
  if (added) {
    if (!existing) return [...reactions, { emoji, inboxIds: [inboxId] }];
    if (existing.inboxIds.includes(inboxId)) return reactions;
    return reactions.map((reaction) => reaction === existing ? { emoji, inboxIds: [...reaction.inboxIds, inboxId] } : reaction);
  }
  if (!existing?.inboxIds.includes(inboxId)) return reactions;
  return reactions
    .map((reaction) => reaction === existing ? { emoji, inboxIds: reaction.inboxIds.filter((id) => id !== inboxId) } : reaction)
    .filter((reaction) => reaction.inboxIds.length);
}
