import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { Component, ElementRef, signal, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { Store } from '@ngrx/store';
import { TimeagoModule } from 'ngx-timeago';
import { LazyImageModule } from '@/modules/lazy-image.module';
import { combineLatest, map } from 'rxjs';

import { GlobalState } from '@/models/global-state';

import { AvatarComponent } from "@/components/avatar/avatar.component";
import { WalletAddressDirective } from '@/directives/wallet-address.directive';

import { selectChatIdentity, selectChatTab, selectConversations, selectNewConversationError, selectUnreadConversations } from '@/state/chat/chat.selectors';

import { setChat, setChatSettingsOpen, setChatTab, signOutOfChat, setCreateConversationWithAddress, setNewConversationError } from '@/state/chat/chat.actions';
import { Web3Service } from '@/services/web3.service';

import { environment } from '@environments/environment';
import { ChatTab } from '@/models/chat';
import { chatTabOf } from '@/utils/chat';
import { TooltipDirective } from '@/directives/tooltip.directive';

@Component({
  standalone: true,
  imports: [
    AsyncPipe,
    TimeagoModule,
    LazyImageModule,
    ReactiveFormsModule,
    NgTemplateOutlet,

    TooltipDirective,
    WalletAddressDirective,
    AvatarComponent
],
  selector: 'app-conversations',
  templateUrl: './conversations.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './conversations.component.scss'
})
export class ConversationsComponent {

  @ViewChild('newConversationToInput') newConversationToInput!: ElementRef<HTMLInputElement>;

  agentAddress = environment.agent.address.toLowerCase();

  tabs: { id: ChatTab, label: string }[] = [
    { id: 'messages', label: 'Messages' },
    { id: 'requests', label: 'Requests' },
    { id: 'blocked', label: 'Blocked' },
  ];
  tab$ = this.store.select(selectChatTab);
  identity$ = this.store.select(selectChatIdentity);

  /** The open tab's chats; null until they're read */
  conversations$ = combineLatest([
    this.store.select(selectConversations),
    this.store.select(selectUnreadConversations),
    this.tab$,
  ]).pipe(
    map(([conversations, unreadConversations, tab]) => {
      if (!conversations) return null;
      return conversations.filter((conversation) => chatTabOf(conversation) === tab).map((conversation) => {
        return { ...conversation, unreadCount: unreadConversations?.[conversation.id] ?? 0 };
      }).sort((a, b) => {
        // Agent conversations always come first
        const aIsAgent = a.peerAddress === this.agentAddress;
        const bIsAgent = b.peerAddress === this.agentAddress;

        if (aIsAgent && !bIsAgent) return -1;
        if (!aIsAgent && bIsAgent) return 1;

        // If neither or both are agent, sort by timestamp (most recent first)
        return b.timestamp.getTime() - a.timestamp.getTime();
      })
    }),
  );

  counts$ = this.store.select(selectConversations).pipe(
    map((conversations) => ({
      requests: conversations?.filter((conversation) => chatTabOf(conversation) === 'requests').length ?? 0,
    })),
  );

  newConversationError$ = this.store.select(selectNewConversationError);

  isCreatingNewConversation = signal(false);
  newConversationTo: FormControl<string | null> = new FormControl(null);

  constructor(
    private store: Store<GlobalState>,
    private web3Svc: Web3Service
  ) {}

  setTab(tab: ChatTab) {
    this.closeNewConversation();
    this.store.dispatch(setChatTab({ tab }));
  }

  openSettings() {
    this.store.dispatch(setChatSettingsOpen({ open: true }));
  }

  signOut() {
    this.store.dispatch(signOutOfChat({}));
  }

  newConversation() {
    this.clearError();
    this.isCreatingNewConversation.set(true);
    setTimeout(() => this.newConversationToInput.nativeElement.focus(), 100);
  }

  closeNewConversation() {
    this.newConversationTo.reset();
    this.isCreatingNewConversation.set(false);
    this.clearError();
  }

  async createConversation($event: Event) {
    $event.preventDefault();
    const to = this.newConversationTo.value?.trim();
    if (!to) return;

    this.clearError();

    const verifiedAddress = await this.web3Svc.verifyAddressOrEns(to);
    if (!verifiedAddress) {
      const error = to.toLowerCase().includes('.eth')
        ? `Couldn't find an address for that ENS name. Check it and try again.`
        : 'Enter a valid address or ENS name.';
      this.store.dispatch(setNewConversationError({ error }));
      return;
    }

    // The form stays open so the address can be fixed if this fails. If it works, the new
    // conversation replaces this view.
    this.store.dispatch(setCreateConversationWithAddress({ address: verifiedAddress }));
  }

  clearError() {
    this.store.dispatch(setNewConversationError({ error: null }));
  }

  goToConversation(conversationId: string) {
    this.store.dispatch(setChat({
      active: true,
      activeConversationId: conversationId
    }));
  }
}
