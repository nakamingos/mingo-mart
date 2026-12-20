import { Injectable } from '@angular/core';

import { Action, Store } from '@ngrx/store';
import { Actions, createEffect, ofType } from '@ngrx/effects';

import { GlobalState, Notification, UnreadConversations } from '@/models/global-state';

import { Observable, EMPTY, concat, from, map, switchMap, distinctUntilChanged, filter, withLatestFrom, of, catchError, tap, combineLatest, mergeMap, takeUntil } from 'rxjs';

import { ChatService } from '@/services/chat.service';
import { DataService } from '@/services/data.service';
import { Web3Service } from '@/services/web3.service';
import { StorageService } from '@/services/storage.service';
import { UtilService } from '@/services/util.service';

import { setWalletAddress } from '@/state/app/app-state.actions';
import { selectWalletAddress } from '@/state/app/app-state.selectors';

import { resetChatSession, setChatConnected, setChatSigningIn, setHasAccount, setConversations, setChat, setActiveConversation, setCreateConversationWithAddress, setNewConversationError, setUnreadConversations, clearUnreadForConversation } from './chat.actions';
import { selectActiveConversation, selectConversations, selectUnreadConversations } from './chat.selectors';

import { upsertNotification } from '@/state/notification/notification.actions';

@Injectable()
export class ChatEffects {

  /** The signed-in wallet's inbox is signed out of: its streams stop */
  // A getter: fields are set before the constructor's parameters are
  private get walletChanged$() {
    return this.actions$.pipe(ofType(resetChatSession));
  }

  // A different wallet (or none): sign out of the previous one's inbox first, or its chats stay up
  // and what's sent goes from it
  hasAccount$ = createEffect(() => this.actions$.pipe(
    ofType(setWalletAddress),
    map(({ walletAddress }) => walletAddress?.toLowerCase()),
    distinctUntilChanged(),
    switchMap((walletAddress) => {
      this.chatSvc.disconnectXmtp();
      if (!walletAddress) return of(resetChatSession());
      return concat(
        of(resetChatSession()),
        from(this.chatSvc.hasStoredUserSalt(walletAddress as `0x${string}`)).pipe(
          map((hasAccount) => setHasAccount({ hasAccount })),
        ),
      );
    }),
  ));

  // If it can't (this browser's chat data is gone, or it isn't one of the inbox's devices any more),
  // the chat window offers to sign in
  loginAccount$ = createEffect(() => this.actions$.pipe(
    ofType(setHasAccount),
    withLatestFrom(this.store.select(selectWalletAddress)),
    filter(([{ hasAccount }, walletAddress]) => !!hasAccount && !!walletAddress),
    switchMap(([_, walletAddress]) => concat(
      of(setChatSigningIn({ signingIn: true })),
      from(this.chatSvc.connectExistingXmtpUser('', walletAddress!.toLowerCase() as `0x${string}`)).pipe(
        map(({ connected, activeInboxId }) => setChatConnected({ connected, activeInboxId })),
        catchError((error) => {
          console.warn('Could not sign in to XMTP on its own', error);
          return EMPTY;
        }),
      ),
      of(setChatSigningIn({ signingIn: false })),
    ).pipe(takeUntil(this.walletChanged$))),
  ));

  conversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    withLatestFrom(this.store.select(selectWalletAddress)),
    filter(([{ connected }, walletAddress]) => connected && !!walletAddress),
    switchMap(([_, walletAddress]) => this.chatSvc.listAndStreamAllDms(walletAddress?.toLowerCase() as `0x${string}`).pipe(
      takeUntil(this.walletChanged$),
      switchMap((convos) => {
        // Get the other person's address (not the logged-in user)
        const otherAddresses = convos.map(convo => {
          return convo.members?.find(member =>
            member?.identifier?.toLowerCase() !== walletAddress?.toLowerCase()
          )?.identifier?.toLowerCase();
        }).filter((address): address is string => !!address);

        return this.dataSvc.addressesAreHolders(otherAddresses).pipe(
          map((allowed) => {
            // console.log({allowed, otherAddresses});
            const allowedAddresses = allowed?.map((res: any) => res?.address) || [];
            return convos.filter((convo) => {
              const otherPersonAddress = convo.members?.find(member =>
                member?.identifier?.toLowerCase() !== walletAddress?.toLowerCase()
              )?.identifier?.toLowerCase();
              return allowedAddresses.includes(otherPersonAddress);
            });
          })
        );
      }),
      map((conversations) => setConversations({ conversations })),
    )),
  ));

  unreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    withLatestFrom(this.store.select(selectWalletAddress)),
    filter(([{ connected }, walletAddress]) => connected && !!walletAddress),
    switchMap(([_, walletAddress]) => {
      return this.chatSvc.streamAllMessages(walletAddress as `0x${string}`).pipe(
        takeUntil(this.walletChanged$),
        withLatestFrom(
          this.store.select(selectConversations),
          this.store.select(selectActiveConversation),
          this.store.select(selectUnreadConversations)
        ),
        switchMap(([streamed, conversations, activeConversation, unreadConversations]) => {
          // Counted under the conversation as listed (the person may have more than one DM with you)
          const listed = conversations?.find((conversation) => this.chatSvc.isMessageInConversation(streamed, conversation));
          const message = { ...streamed, conversationId: listed?.id ?? streamed.conversationId };

          // If message is for active conversation, clear its unread count
          if (activeConversation && this.chatSvc.isMessageInConversation(message, activeConversation)) {
            return of([
              clearUnreadForConversation({ conversationId: activeConversation.id })
            ]);
          }

          if (walletAddress === message.senderAddress) return of([]);

          // Skip if no sender address
          if (!message.senderAddress) return of([]);

          // Check if sender is a holder before processing notification
          return this.dataSvc.addressesAreHolders([message.senderAddress]).pipe(
            map((allowed) => {
              const allowedAddresses = allowed?.map((res: any) => res?.address) || [];
              const isHolderAllowed = allowedAddresses.includes(message.senderAddress?.toLowerCase());

              if (!isHolderAllowed) {
                return []; // Don't process messages from non-holders
              }

              const notification = {
                id: this.utilSvc.createIdFromString(message.conversationId),
                timestamp: Date.now(),
                type: 'chat',
                function: 'chatMessage',
                chatAddress: message.senderAddress,
                conversationId: message.conversationId,
              } as Notification;

              // Message is for inactive conversation - increment unread count
              const existingUnreadCount = unreadConversations?.[message.conversationId];
              if (existingUnreadCount !== undefined) {
                return [
                  upsertNotification({ notification }),
                  setUnreadConversations({
                    unreadConversations: {
                      ...(unreadConversations || {}),
                      [message.conversationId]: existingUnreadCount + 1
                    }
                  })
                ];
              }

              return [
                upsertNotification({ notification }),
                setUnreadConversations({
                  unreadConversations: {
                    ...(unreadConversations || {}),
                    [message.conversationId]: 1
                  }
                })
              ];
            })
          );
        }),
        mergeMap(actions => actions)
      )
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
    ofType(setChat),
    switchMap(({ activeConversationId }) => {
      if (!activeConversationId) return of(null);
      return this.chatSvc.getAndStreamConversationMessages(activeConversationId).pipe(takeUntil(this.walletChanged$));
    }),
    map((conversation) => setActiveConversation({ conversation })),
  ));

  clearUnreadOnActivate$ = createEffect(() => this.actions$.pipe(
    ofType(setActiveConversation),
    filter(({ conversation }) => !!conversation?.id),
    map(({ conversation }) => clearUnreadForConversation({ conversationId: conversation!.id }))
  ));

  loadUnreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setChatConnected),
    withLatestFrom(this.store.select(selectWalletAddress)),
    filter(([{ connected }, walletAddress]) => connected && !!walletAddress),
    switchMap(([_, walletAddress]) =>
      from(this.storageSvc.getItem<UnreadConversations>(this.getUnreadStorageKey(walletAddress!), true)).pipe(
        map((storedUnreadConversations) =>
          setUnreadConversations({ unreadConversations: storedUnreadConversations || {} })
        )
      )
    )
  ));

  persistUnreadConversations$ = createEffect(() => this.actions$.pipe(
    ofType(setUnreadConversations, clearUnreadForConversation),
    withLatestFrom(
      this.store.select(selectWalletAddress),
      this.store.select(selectUnreadConversations)
    ),
    filter(([_, walletAddress, __]) => !!walletAddress),
    tap(([action, walletAddress, currentUnreadConversations]) => {
      this.storageSvc.setItem(this.getUnreadStorageKey(walletAddress!), currentUnreadConversations || {}, true);
    })
  ), { dispatch: false });

  constructor(
    private store: Store<GlobalState>,
    private actions$: Actions,
    private chatSvc: ChatService,
    private dataSvc: DataService,
    private web3Svc: Web3Service,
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
