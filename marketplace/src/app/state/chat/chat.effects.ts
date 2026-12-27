import { Injectable } from '@angular/core';

import { Action, Store } from '@ngrx/store';
import { Actions, createEffect, ofType } from '@ngrx/effects';

import { ConsentState } from '@xmtp/browser-sdk';

import { ChatIdentity } from '@/models/chat';
import { GlobalState, Notification, UnreadConversations } from '@/models/global-state';

import { Observable, EMPTY, combineLatest, concat, concatMap, defer, from, map, switchMap, distinctUntilChanged, filter, withLatestFrom, of, catchError, tap, mergeMap, takeUntil } from 'rxjs';

import { ChatService, sameIdentity } from '@/services/chat.service';
import { StorageService } from '@/services/storage.service';
import { UtilService } from '@/services/util.service';

import { selectConfig, selectWalletAddress } from '@/state/app/app-state.selectors';

import { resetChatSession, signOutOfChat, setChatConnected, setChatSigningIn, setHasAccount, setConversations, setChat, setActiveConversation, setCreateConversationWithAddress, setNewConversationError, setUnreadConversations, clearUnreadForConversation } from './chat.actions';
import { selectActiveConversation, selectChatIdentity, selectConversations, selectUnreadConversations } from './chat.selectors';

import { upsertNotification } from '@/state/notification/notification.actions';

@Injectable()
export class ChatEffects {

  /** The signed-in inbox is signed out of: its streams stop */
  // A getter: fields are set before the constructor's parameters are
  private get sessionEnded$() {
    return this.actions$.pipe(ofType(resetChatSession));
  }

  /**
   * Signs in on its own, on loading the page and when the wallet changes: to the wallet's inbox or
   * the burner's, whichever was used last. A different wallet (or none) signs out of the previous
   * one's first, or its chats stay up and what's sent goes from it; a burner stays signed in.
   * With chat turned off (_global_config.chat), nobody is signed in.
   */
  session$ = createEffect(() => combineLatest([
    this.store.select(selectWalletAddress).pipe(map((walletAddress) => walletAddress?.toLowerCase()), distinctUntilChanged()),
    this.store.select(selectConfig).pipe(map((config) => config.chat), distinctUntilChanged()),
  ]).pipe(
    switchMap(([walletAddress, enabled]) => enabled ? from(this.chatSvc.savedIdentity(walletAddress)) : of(null)),
    filter((identity) => !sameIdentity(identity, this.chatSvc.identity)),
    // (Not switchMap: a wallet change that changes nothing mustn't stop a burner's sign in)
    mergeMap((identity) => {
      this.chatSvc.disconnectXmtp();
      if (!identity) return of(resetChatSession());
      return concat(
        of(resetChatSession()),
        from(this.chatSvc.hasStoredUserSalt(identity.address)).pipe(
          mergeMap((hasAccount) => concat(
            of(setHasAccount({ hasAccount })),
            hasAccount ? this.connect(identity) : EMPTY,
          )),
          takeUntil(this.sessionEnded$),
        ),
      );
    }),
  ));

  // If it can't (this browser's chat data is gone, or it isn't one of the inbox's devices any more),
  // the chat window offers to sign in
  private connect(identity: ChatIdentity): Observable<Action> {
    return concat(
      of(setChatSigningIn({ signingIn: true })),
      defer(() => this.chatSvc.connectExistingXmtpUser('', identity)).pipe(
        map((session) => setChatConnected(session)),
        catchError((error) => {
          console.warn('Could not sign in to XMTP on its own', error);
          return EMPTY;
        }),
      ),
      of(setChatSigningIn({ signingIn: false })),
    );
  }

  signOut$ = createEffect(() => this.actions$.pipe(
    ofType(signOutOfChat),
    concatMap(async ({ deleteBurner }) => {
      this.chatSvc.disconnectXmtp();
      await this.chatSvc.setMode('signed-out');
      if (deleteBurner) await this.chatSvc.deleteBurner();
      return resetChatSession();
    }),
  ));

  // The one signed in to is the one to sign in to next time
  rememberIdentity$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    tap(({ identity }) => this.chatSvc.setMode(identity.kind)),
  ), { dispatch: false });

  conversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    filter(({ connected }) => connected),
    switchMap(() => this.chatSvc.watchConversations().pipe(takeUntil(this.sessionEnded$))),
    map((conversations) => setConversations({ conversations })),
  ));

  unreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    filter(({ connected }) => connected),
    switchMap(() => this.chatSvc.watchEvents().pipe(takeUntil(this.sessionEnded$))),
    withLatestFrom(
      this.store.select(selectConversations),
      this.store.select(selectActiveConversation),
      this.store.select(selectUnreadConversations),
    ),
    mergeMap(([event, conversations, activeConversation, unreadConversations]) => {
      if (event.type !== 'message' || event.message.kind === 'system') return [];

      // If message is for active conversation, clear its unread count
      if (activeConversation && this.chatSvc.isInConversation(event, activeConversation)) {
        return [clearUnreadForConversation({ conversationId: activeConversation.id })];
      }

      // Requests are quiet: only people you accepted count and notify
      if (event.self || event.consentState !== ConsentState.Allowed) return [];

      // Counted under the conversation as listed (the person may have more than one DM with you)
      const listed = conversations?.find((conversation) => this.chatSvc.isInConversation(event, conversation));
      const conversationId = listed?.id ?? event.conversationId;

      const notification = {
        id: this.utilSvc.createIdFromString(conversationId),
        timestamp: Date.now(),
        type: 'chat',
        function: 'chatMessage',
        chatAddress: event.peerAddress,
        conversationId,
      } as Notification;

      return [
        upsertNotification({ notification }),
        setUnreadConversations({
          unreadConversations: {
            ...(unreadConversations || {}),
            [conversationId]: (unreadConversations?.[conversationId] ?? 0) + 1,
          },
        }),
      ];
    }),
  ));

  createConversationWithAddress$ = createEffect(() => this.actions$.pipe(
    ofType(setCreateConversationWithAddress),
    filter(({ address }) => !!address),
    map(({ address }) => address.toLowerCase()),
    switchMap((address) => from(this.chatSvc.canMessage(address)).pipe(
      switchMap((canMessage) => {
        if (!canMessage) {
          return this.showNewConversationError(`This address doesn't have an XMTP inbox yet, so you can't chat with it.`);
        }
        return from(this.chatSvc.createConversation(address)).pipe(
          map((conversationId) => setChat({ active: true, activeConversationId: conversationId }))
        );
      }),
      catchError((error) => {
        console.error('Error creating conversation', error);
        return this.showNewConversationError(`Couldn't start the chat. Please try again.`);
      })
    )),
  ));

  activeConversation$ = createEffect(() => this.actions$.pipe(
    ofType(setChat, resetChatSession),
    map((action) => action.type === setChat.type ? action.activeConversationId : null),
    distinctUntilChanged(),
    switchMap((id) => {
      if (!id) return of(setActiveConversation({ conversation: null }));
      return concat(
        // Not the last one's messages while this one's are read
        of(setActiveConversation({ conversation: null })),
        defer(() => this.chatSvc.watchConversation(id)).pipe(
          map((conversation) => setActiveConversation({ conversation })),
          catchError((error) => {
            console.error('Could not open the chat', error);
            return this.showNewConversationError(`Couldn't open that chat. Please try again.`);
          }),
        ),
      );
    }),
  ));

  clearUnreadOnActivate$ = createEffect(() => this.actions$.pipe(
    ofType(setActiveConversation),
    filter(({ conversation }) => !!conversation?.id),
    map(({ conversation }) => clearUnreadForConversation({ conversationId: conversation!.id }))
  ));

  loadUnreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    filter(({ connected }) => connected),
    switchMap(({ identity }) =>
      from(this.storageSvc.getItem<UnreadConversations>(this.getUnreadStorageKey(identity.address), true)).pipe(
        map((storedUnreadConversations) =>
          setUnreadConversations({ unreadConversations: storedUnreadConversations || {} })
        ),
        takeUntil(this.sessionEnded$),
      )
    )
  ));

  persistUnreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setUnreadConversations, clearUnreadForConversation),
    withLatestFrom(
      this.store.select(selectChatIdentity),
      this.store.select(selectUnreadConversations)
    ),
    tap(([_, identity, currentUnreadConversations]) => {
      if (identity) this.storageSvc.setItem(this.getUnreadStorageKey(identity.address), currentUnreadConversations || {}, true);
    })
  ), { dispatch: false });

  constructor(
    private store: Store<GlobalState>,
    private actions$: Actions,
    private chatSvc: ChatService,
    private storageSvc: StorageService,
    private utilSvc: UtilService,
  ) {}

  /** Shows the error on the conversation list. setChat clears the last error, so it goes first. */
  private showNewConversationError(error: string): Observable<Action> {
    return of(setChat({ active: true }), setNewConversationError({ error }));
  }

  private getUnreadStorageKey(walletAddress: string): string {
    return `chat-unread-conversations-${walletAddress.toLowerCase()}`;
  }
}
