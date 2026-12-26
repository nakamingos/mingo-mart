import { Component, signal, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, CommonModule } from '@angular/common';

import { Store } from '@ngrx/store';
import { Observable, combineLatest, map } from 'rxjs';

import { ConversationComponent } from './conversation/conversation.component';
import { ConversationsComponent } from './conversations/conversations.component';
import { LoginComponent } from './login/login.component';
import { SettingsComponent } from './settings/settings.component';

import { selectChat, selectChatConnected, selectChatSettingsOpen } from '@/state/chat/chat.selectors';
import { selectConfig } from '@/state/app/app-state.selectors';

import { ViewType } from '@/models/chat';
import { GlobalState } from '@/models/global-state';
import { setChat } from '@/state/chat/chat.actions';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    AsyncPipe,

    LoginComponent,
    ConversationsComponent,
    ConversationComponent,
    SettingsComponent,
  ],
  selector: 'app-chat',
  templateUrl: './chat.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './chat.component.scss'
})
export class ChatComponent {

  activeViewTitle = signal<string | null>(null);

  activeView$: Observable<ViewType> = combineLatest([
    this.store.select(selectChat),
    this.store.select(selectChatConnected),
    this.store.select(selectChatSettingsOpen),
  ]).pipe(
    map(([{ activeConversationId }, { connected }, settingsOpen]) => {
      if (!connected) return 'login';
      if (activeConversationId) return 'conversation';
      return settingsOpen ? 'settings' : 'conversations';
    }),
  );

  constructor(
    private store: Store<GlobalState>,
  ) {}

  setChatTitle(title: string | null) {
    this.activeViewTitle.set(title);
  }

  closeChat() {
    this.store.dispatch(setChat({ active: false }));
  }
}
