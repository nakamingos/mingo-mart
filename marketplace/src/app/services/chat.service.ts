import { Injectable } from '@angular/core';
import { BehaviorSubject, from, merge, Observable, Subject, timer } from 'rxjs';
import { concatMap, debounceTime, filter, retry, share, switchMap } from 'rxjs/operators';

import { toBytes } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { AsyncStreamProxy, Attachment, Backend, Client, ClientOptions, ConsentEntityType, ConsentState, ContentType, createBackend, decryptAttachment, DecodedMessage, Dm, encodeAttachment, encodeText, EnrichedReply, getInboxIdForIdentifier, GroupUpdated, Identifier, IdentifierKind, isGroupUpdated, isReaction, isReadReceipt, isReply, LogLevel, Opfs, Reaction, ReactionAction, ReactionSchema, RemoteAttachment, Signer, SortDirection } from '@xmtp/browser-sdk';

import { ChatAttachment, ChatEvent, ChatIdentity, ChatMode, ChatQuote, NormalizedConversation, NormalizedConversationWithMessages, NormalizedMessage } from '@/models/chat';
import { applyReaction } from '@/utils/chat';
import { isPicture, pictureType } from '@/utils/chat-picture';

import { Web3Service } from './web3.service';
import { UtilService } from './util.service';
import { StorageService } from './storage.service';

import { environment } from '@environments/environment';

/** XMTP lets an inbox have at most this many devices (installations) at once */
export const XMTP_MAX_INSTALLATIONS = 10;

/** Remote pictures bigger than this aren't fetched */
const MAX_REMOTE_BYTES = 25 * 1024 * 1024;

const MESSAGE_COUNT = 100;

/** Not messages of their own: they belong to others */
const NOT_MESSAGES = [ContentType.Reaction, ContentType.ReadReceipt];

/**
 * Where an inbox's devices leave older messages, encrypted, for its new ones. Through our Worker
 * (worker/chat-history.ts): XMTP's own server turns web pages down. Its test network's doesn't.
 */
const HISTORY_URL = environment.agent.env === 'production' ? 'https://mingomart.net/xmtp-history' : undefined;

/** Older messages come in without a sign: when to look for them, in seconds after they could */
const HISTORY_CHECKS = [3, 6, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300];

const BURNER_KEY = 'chat-burner';
const MODE_KEY = 'chat-mode';

/** One of an inbox's devices, as the network has it */
export interface ChatInstallation {
  id: string;
  bytes: Uint8Array;
  /** When it was added, if known */
  added: Date | null;
}

/** An address's inbox on the network: none, or its id and devices */
export type InboxStatus = { inboxId: null } | { inboxId: string, installations: ChatInstallation[] };

type Session = { connected: boolean, activeInboxId: string | undefined, identity: ChatIdentity };

/** Chat can't work in this browser, or at this address: why, in words for the user */
export class ChatUnavailableError extends Error {}

export function sameIdentity(a: ChatIdentity | null, b: ChatIdentity | null): boolean {
  return a?.kind === b?.kind && a?.address === b?.address;
}

@Injectable({
  providedIn: 'root'
})
export class ChatService {

  private backend?: Promise<Backend>;

  /** XMTP client instance */
  private client?: Client<unknown>;

  /** Who's signed in, or being signed in */
  identity: ChatIdentity | null = null;
  /** Goes up whenever that changes: a sign in that finishes after it is too late, and dropped */
  private session = 0;

  /** The signed-in inbox's stream of messages, shared by everything that listens */
  private events$?: Observable<ChatEvent>;
  /** A chat was accepted or blocked (here, or on another of the inbox's devices) */
  private consentChanged$ = new Subject<void>();
  /** Every chat to read again */
  private reloadChats$ = new Subject<void>();
  /** A chat to read again */
  private reload$ = new Subject<string>();
  /** When older messages were last asked for, or a chat came that could have some */
  private historyExpected$ = new BehaviorSubject(0);
  /** Older messages may have come since the last time */
  private historyCheck$ = this.historyExpected$.pipe(switchMap((since) => merge(...HISTORY_CHECKS
    .map((seconds) => since + seconds * 1000 - Date.now())
    .filter((wait) => wait > 0)
    .map((wait) => timer(wait)))));

  /** The files in the messages read so far, and those shown */
  private attachments = new Map<string, Attachment | RemoteAttachment>();
  private loaded = new Map<string, Promise<LoadedAttachment>>();
  private objectUrls: string[] = [];

  /** Addresses of the people in the chats read so far, by inbox */
  private addresses = new Map<string, string>();

  /** XMTP client configuration options */
  private clientOptions: ClientOptions = {
    env: environment.agent.env,
    historySyncUrl: HISTORY_URL,
    loggingLevel: LogLevel.Off,
    // structuredLogging: true,
  };

  constructor(
    private web3Svc: Web3Service,
    private utilSvc: UtilService,
    private storageSvc: StorageService
  ) {
    // Clears all data from OPFS
    // navigator.storage.getDirectory().then(async (rootDir) => {
    //   await rootDir.removeEntry('.opfs-libxmtp-metadata', { recursive: true });
    //   console.log('Deleted .opfs-libxmtp-metadata');
    // });
  }

  // ---------------------------------------------------------------------------
  // Who's signed in
  // ---------------------------------------------------------------------------

  /** Who this browser signs in to chat on its own, with this wallet connected (or none) */
  async savedIdentity(walletAddress: string | null | undefined): Promise<ChatIdentity | null> {
    const mode = await this.storageSvc.getItem<ChatMode>(MODE_KEY, true) ?? 'wallet';
    if (mode === 'signed-out') return null;
    if (mode === 'burner') return this.burnerIdentity();
    return walletAddress ? { address: walletAddress.toLowerCase() as `0x${string}`, kind: 'wallet' } : null;
  }

  async setMode(mode: ChatMode): Promise<void> {
    await this.storageSvc.setItem(MODE_KEY, mode, true);
  }

  /** This browser's burner, if it has one */
  async burnerIdentity(): Promise<ChatIdentity | null> {
    const key = await this.storageSvc.getItem<`0x${string}`>(BURNER_KEY, true);
    return key ? { address: privateKeyToAccount(key).address.toLowerCase() as `0x${string}`, kind: 'burner' } : null;
  }

  /** This browser's burner, made if it doesn't have one */
  async getOrCreateBurner(): Promise<ChatIdentity> {
    const existing = await this.burnerIdentity();
    if (existing) return existing;
    await this.storageSvc.setItem(BURNER_KEY, generatePrivateKey(), true);
    return (await this.burnerIdentity())!;
  }

  /** Deletes the burner's key and its chats from this browser. Nobody can sign in as it again. */
  async deleteBurner(): Promise<void> {
    const burner = await this.burnerIdentity();
    if (!burner) return;
    const inboxId = await this.inboxIdOf(burner.address).catch(() => undefined);
    await this.storageSvc.removeItem(BURNER_KEY, true);
    await this.storageSvc.removeItem(`user-salt-${burner.address}`, true);
    await this.storageSvc.removeItem(`chat-unread-conversations-${burner.address}`, true);

    if (inboxId) await this.deleteChatFiles(inboxId);
  }

  /** Deletes an inbox's chats from this browser (its client has to be closed) */
  private async deleteChatFiles(inboxId: string): Promise<void> {
    try {
      const files = await Opfs.create();
      for (const file of await files.listFiles()) {
        if (file.includes(inboxId)) await files.deleteFile(file);
      }
      files.close();
    } catch (error) {
      // (Nothing can use what's left: the burner's key is gone, or the network has removed it)
      console.warn('Could not delete the chats in this browser', error);
    }
  }

  /**
   * Signs in to an inbox with a signature: makes the inbox, or adds this browser to its devices
   * @param passcode Passcode used to encrypt the user's XMTP keys
   * @throws Error if XMTP client creation fails or encryption key generation fails
   */
  async createXmtpUser(passcode: string, identity: ChatIdentity): Promise<Session> {
    await this.checkStorage();
    const session = this.begin(identity);
    try {
      const dbEncryptionKey = await this.createEncryptionKeyFromPasscode(passcode, identity.address);
      const client = await Client.create(await this.signerFor(identity), {
        ...this.clientOptions,
        dbEncryptionKey,
        disableAutoRegister: true,
      });
      this.use(client, session);

      // On its own, so a refused signature closes the client. Left open, it keeps this browser's
      // chat storage to itself: the next sign in saves nothing, and has to be done again (adding
      // another device) on the next visit.
      if (!(await client.isRegistered())) await client.register();

      // Newer XMTP clients don't ask the user's other devices for message history on their own.
      // Signing in shouldn't fail if there is none, or the request fails.
      await this.askForHistory(client).catch((err) => console.warn('Could not request chat history', err));
      return await this.finishSignIn(client, session, identity);
    } catch (error) {
      this.abandon(session);
      throw error;
    }
  }

  /**
   * Signs in to an inbox with what this browser has (no signature)
   * @param passcode Passcode used to decrypt the stored XMTP keys
   * @throws Error if this browser isn't one of the inbox's devices, or the passcode is wrong
   */
  async connectExistingXmtpUser(passcode: string, identity: ChatIdentity): Promise<Session> {
    await this.checkStorage();
    const session = this.begin(identity);
    try {
      const identifier: Identifier = {
        identifier: identity.address,
        identifierKind: IdentifierKind.Ethereum,
      };

      const dbEncryptionKey = await this.getEncryptionKeyWithPasscode(passcode, identity.address);

      const client = await Client.build(identifier, {
        ...this.clientOptions,
        dbEncryptionKey,
      });

      // This browser isn't one of the inbox's devices (or its data here is gone)
      if (!(await client.isRegistered())) {
        client.close();
        throw new Error('This browser is not signed in to XMTP');
      }
      this.use(client, session);

      if (await this.wasRemoved(client)) {
        const { inboxId } = client;
        client.close();
        // So signing in again adds it as a new device: a removed one can't come back
        await this.deleteChatFiles(inboxId!);
        throw new Error('This browser was removed from the inbox');
      }
      return await this.finishSignIn(client, session, identity);
    } catch (error) {
      this.abandon(session);
      throw error;
    }
  }

  /**
   * XMTP keeps chats in the browser's private file storage. Without it its worker crashes and never
   * answers, so signing in would wait forever.
   * @throws ChatUnavailableError if there is none
   */
  private async checkStorage(): Promise<void> {
    if (!window.isSecureContext) throw new ChatUnavailableError('Chat only works on a secure (https) address.');
    try {
      await navigator.storage.getDirectory();
    } catch {
      throw new ChatUnavailableError(`This browser doesn't let chat save its messages. Private windows often don't.`);
    }
  }

  /** Whether another device removed this one: what's saved here doesn't know until it's asked */
  private async wasRemoved(client: Client<any>): Promise<boolean> {
    try {
      // (The client's own lookup adds what's new to what it knows, so it never misses this device
      // because the network is behind)
      const { installations } = await client.preferences.fetchInboxState();
      return !installations.some(({ id }) => id === client.installationId);
    } catch (error) {
      console.warn("Could not check this browser is still one of the inbox's devices", error);
      return false;
    }
  }

  /** Starts signing someone in, in place of whoever was */
  private begin(identity: ChatIdentity): number {
    this.disconnectXmtp();
    this.identity = identity;
    return this.session;
  }

  private use(client: Client<any>, session: number): void {
    if (session !== this.session) {
      client.close();
      throw new Error('Signed in to someone else meanwhile');
    }
    this.client = client;
  }

  /** Signing in failed: nobody is, unless someone else has started to */
  private abandon(session: number): void {
    if (session === this.session) this.disconnectXmtp();
  }

  private async finishSignIn(client: Client<any>, session: number, identity: ChatIdentity): Promise<Session> {
    await client.preferences.sync();
    await client.conversations.sync();
    await client.conversations.syncAll();
    if (session !== this.session) throw new Error('Signed in to someone else meanwhile');
    return { connected: true, activeInboxId: client.inboxId, identity };
  }

  /** The XMTP network, for lookups without a client */
  private getBackend(): Promise<Backend> {
    return this.backend ??= createBackend({ env: environment.agent.env });
  }

  /**
   * An address's inbox on the network, whichever browser or app made it, and its devices
   * @throws Error if the network can't be reached (not to be mistaken for having no inbox)
   */
  async inboxStatus(address: `0x${string}`): Promise<InboxStatus> {
    const backend = await this.getBackend();
    const inboxId = await this.inboxIdOf(address);
    if (!inboxId) return { inboxId: null };

    const [state] = await Client.fetchInboxStates([inboxId], backend);
    const installations = (state?.installations ?? []).map((installation) => ({
      id: installation.id,
      bytes: installation.bytes,
      added: installation.clientTimestampNs ? new Date(Number(installation.clientTimestampNs / 1_000_000n)) : null,
    }));
    return { inboxId, installations };
  }

  private async inboxIdOf(address: string): Promise<string | undefined> {
    return getInboxIdForIdentifier(await this.getBackend(), {
      identifier: address.toLowerCase(),
      identifierKind: IdentifierKind.Ethereum,
    });
  }

  /**
   * Signs in to an inbox in this browser: without a signature if this browser already is one of its
   * devices, otherwise by adding it (or making the inbox), which the wallet signs
   * @returns The inbox's devices instead, when it already has the most XMTP allows and this isn't one
   */
  async signIn(identity: ChatIdentity): Promise<Session | { limit: { inboxId: string, installations: ChatInstallation[] } }> {
    try {
      return await this.connectExistingXmtpUser('', identity);
    } catch (error) {
      if (error instanceof ChatUnavailableError) throw error;
      // Not one of its devices yet (or its data in this browser is gone)
    }

    const status = await this.inboxStatus(identity.address);
    if (status.inboxId && status.installations.length >= XMTP_MAX_INSTALLATIONS) return { limit: status };
    return this.createXmtpUser('', identity);
  }

  /**
   * Removes devices from an address's inbox, which the wallet signs. They can't read or send
   * its messages any more.
   */
  async revokeInstallations(identity: ChatIdentity, inboxId: string, installations: ChatInstallation[]): Promise<void> {
    await Client.revokeInstallations(await this.signerFor(identity), inboxId, installations.map((installation) => installation.bytes), await this.getBackend());
  }

  /** The signed-in inbox's devices, this browser first and then the newest, and which one it is */
  async devices(): Promise<{ inboxId: string, currentId: string | undefined, installations: ChatInstallation[] }> {
    const status = await this.inboxStatus(this.identity!.address);
    if (!status.inboxId) throw new Error('Inbox not found');
    const currentId = this.connected.installationId;
    const installations = [...status.installations].sort((a, b) =>
      Number(b.id === currentId) - Number(a.id === currentId) || (b.added?.getTime() ?? 0) - (a.added?.getTime() ?? 0));
    return { inboxId: status.inboxId, currentId, installations };
  }

  /**
   * Fetches every chat again, and asks the inbox's other devices for older messages. Those come
   * later, if one of them is on.
   */
  async syncEverything(): Promise<void> {
    const client = this.connected;
    await client.preferences.sync();
    await client.conversations.sync();
    await client.conversations.syncAll([ConsentState.Allowed, ConsentState.Unknown, ConsentState.Denied]);
    await this.askForHistory(client);
    this.reloadChats$.next();
  }

  /** Asks the inbox's other devices for older messages. They come once one of them is on. */
  private async askForHistory(client: Client<any>): Promise<void> {
    await client.sendSyncRequest(undefined, HISTORY_URL);
    this.historyExpected$.next(Date.now());
  }

  /**
   * Disconnects from XMTP by closing the client connection
   * Should be called when user logs out or switches accounts
   */
  disconnectXmtp(): void {
    this.session++;
    this.identity = null;
    this.events$ = undefined;
    this.historyExpected$.next(0);
    this.client?.close();
    this.client = undefined;

    this.objectUrls.forEach((url) => URL.revokeObjectURL(url));
    this.objectUrls = [];
    this.attachments.clear();
    this.loaded.clear();
    this.addresses.clear();
  }

  private get connected(): Client<unknown> {
    if (!this.client) throw new Error('Not signed in to XMTP');
    return this.client;
  }

  // ---------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------

  /** The signed-in inbox's chats, newest first, again whenever one changes */
  watchConversations(): Observable<NormalizedConversation[]> {
    const client = this.connected;
    return new Observable<NormalizedConversation[]>((observer) => {
      let conversations: NormalizedConversation[] = [];
      let closed = false;
      let newChats: AsyncStreamProxy<unknown> | undefined;

      const emit = () => {
        if (closed) return;
        conversations.sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
        observer.next([...conversations]);
      };

      // All of them: other consent states aren't listed unless asked for
      const list = async () => {
        const dms = await client.conversations.listDms({
          consentStates: [ConsentState.Allowed, ConsentState.Denied, ConsentState.Unknown],
        });
        const read = await Promise.all(dms.map((dm) => this.normalizeDmConversation(dm)));
        conversations = read.filter((conversation): conversation is NormalizedConversation => !!conversation);
        emit();
      };

      // Added in the order they happened, whichever is read first
      const add = async (id: string, event?: ChatEvent) => {
        const index = conversations.findIndex((conversation) => conversation.id === id
          || (!!event?.peerInboxId && conversation.peerInboxId === event.peerInboxId));
        if (index >= 0 && event?.type === 'message') {
          conversations[index] = {
            ...conversations[index],
            timestamp: event.message.timestamp,
            latestMessageContent: event.message.content,
            consentState: event.consentState,
            empty: conversations[index].empty && event.message.kind === 'system',
          };
          return emit();
        }
        if (index >= 0) return;

        const conversation = await client.conversations.getConversationById(id);
        const normalized = conversation instanceof Dm ? await this.normalizeDmConversation(conversation) : null;
        if (!normalized || conversations.some(({ peerInboxId }) => peerInboxId === normalized.peerInboxId)) return;
        conversations = [...conversations, normalized];
        emit();
      };

      const changes = merge(
        from(list()),
        this.watchEvents().pipe(
          filter((event) => event.type === 'message'),
          concatMap((event) => add(event.conversationId, event)),
        ),
        merge(this.consentChanged$, this.reloadChats$, this.historyCheck$).pipe(debounceTime(50), concatMap(() => list())),
      ).subscribe({ error: (error) => observer.error(error) });

      client.conversations.stream({
        onValue: (conversation) => {
          if (!(conversation instanceof Dm)) return;
          add(conversation.id).catch((error) => console.error('Could not read a new chat', error));
          // Another device that let this one into the chat sends its older messages next
          this.historyExpected$.next(Date.now());
        },
        onError: (error) => console.error('Chat stream error', error),
      }).then((stream) => {
        newChats = stream;
        if (closed) stream.end();
      }, (error) => observer.error(error));

      return () => {
        closed = true;
        changes.unsubscribe();
        newChats?.end();
      };
    });
  }

  /** Every message and reaction as it arrives, in accepted chats and requests; yours too */
  watchEvents(): Observable<ChatEvent> {
    const client = this.connected;
    return this.events$ ??= new Observable<ChatEvent>((observer) => {
      let closed = false;
      const streams: AsyncStreamProxy<unknown>[] = [];
      const keep = (stream: AsyncStreamProxy<unknown>) => { closed ? stream.end() : streams.push(stream); };
      // One after the other, so they stay in order
      let queue = Promise.resolve();

      client.conversations.streamAllMessages({
        consentStates: [ConsentState.Allowed, ConsentState.Unknown],
        onValue: (message) => {
          queue = queue.then(async () => {
            if (closed) return;
            const event = await this.toEvent(message as DecodedMessage);
            if (event && !closed) observer.next(event);
          }).catch((error) => console.error('Error normalizing streamed message:', error));
        },
        onError: (error) => console.error('Message stream error', error),
        // It tried again on its own first (retried again below)
        onFail: () => observer.error(new Error('All messages stream failed')),
      }).then(keep, (error) => observer.error(error));

      // Accepted or blocked on another device
      client.preferences.streamConsent({
        onValue: () => this.consentChanged$.next(),
      }).then(keep, (error) => console.warn('Could not follow accepted and blocked chats', error));

      return () => {
        closed = true;
        streams.forEach((stream) => stream.end());
      };
    }).pipe(retry({ delay: 10_000 }), share());
  }

  /** Whether something new belongs in a chat. Two people can end up with more than one DM between
   * them (one made on a device that didn't know of the other), which XMTP shows as one: a message in
   * any of them is in it, so DMs go by the other person.
   */
  isInConversation(event: ChatEvent, conversation: { id: string, peerInboxId?: string }): boolean {
    if (event.conversationId === conversation.id) return true;
    return !!event.peerInboxId && event.peerInboxId === conversation.peerInboxId;
  }

  /** A chat with its most recent messages (oldest first), again whenever something in it changes */
  watchConversation(conversationId: string): Observable<NormalizedConversationWithMessages> {
    const client = this.connected;
    return new Observable<NormalizedConversationWithMessages>((observer) => {
      let current: NormalizedConversationWithMessages | null = null;
      // What arrives while it's being read, applied after
      let early: ChatEvent[] = [];

      const read = async () => {
        const conversation = await client.conversations.getConversationById(conversationId);
        const info = conversation instanceof Dm ? await this.normalizeDmConversation(conversation) : null;
        if (!conversation || !info) throw new Error('Conversation not found');

        const newest = await conversation.messages({
          limit: BigInt(MESSAGE_COUNT),
          direction: SortDirection.Descending,
          excludeContentTypes: NOT_MESSAGES,
        });
        const messages = await Promise.all(newest.map((message) => this.normalizeMessage(message)));
        current = { ...info, messages: messages.sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime()) };
        early.forEach(apply);
        early = [];
        observer.next(current);
      };

      const apply = (event: ChatEvent) => {
        if (!current || !this.isInConversation(event, current)) return;
        if (event.type === 'message') {
          if (current.messages.some(({ id }) => id === event.message.id)) return;
          const messages = [...current.messages, event.message].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
          current = { ...current, consentState: event.consentState, messages: messages.slice(-MESSAGE_COUNT) };
          return;
        }
        const { messageId, inboxId, emoji, added } = event;
        current = {
          ...current,
          messages: current.messages.map((message) => {
            if (message.id !== messageId) return message;
            const reactions = applyReaction(message.reactions, inboxId, emoji, added);
            return reactions === message.reactions ? message : { ...message, reactions };
          }),
        };
      };

      const changes = merge(
        this.watchEvents().pipe(concatMap(async (event) => {
          if (!current) return void early.push(event);
          const before = current;
          apply(event);
          if (current !== before) observer.next(current);
        })),
        from(read()),
        merge(
          this.reload$.pipe(filter((id) => id === conversationId)),
          merge(this.consentChanged$, this.historyCheck$).pipe(debounceTime(50)),
        ).pipe(concatMap(() => read())),
      ).subscribe({ error: (error) => observer.error(error) });

      return () => changes.unsubscribe();
    });
  }

  /** Fetches what's missing from a chat, asks the inbox's other devices for its older messages, and shows it again */
  async syncConversation(conversationId: string): Promise<void> {
    const client = this.connected;
    await client.conversations.sync();
    const conversation = await client.conversations.getConversationById(conversationId);
    await conversation?.sync();
    await this.askForHistory(client);
    this.reload$.next(conversationId);
  }

  private async normalizeDmConversation(dm: Dm): Promise<NormalizedConversation | null> {
    try {
      const [peerInboxId, members, [latest]] = await Promise.all([
        dm.peerInboxId(),
        dm.members(),
        dm.messages({ limit: BigInt(1), direction: SortDirection.Descending, excludeContentTypes: NOT_MESSAGES }),
      ]);
      for (const { inboxId, accountIdentifiers } of members) {
        const address = accountIdentifiers[0]?.identifier.toLowerCase();
        if (address) this.addresses.set(inboxId, address);
      }
      // A chat just started can come without them yet
      if (!this.addresses.has(peerInboxId)) {
        const [state] = await this.connected.preferences.fetchInboxStates([peerInboxId]);
        const address = state?.accountIdentifiers[0]?.identifier.toLowerCase();
        if (address) this.addresses.set(peerInboxId, address);
      }

      const message = latest && await this.normalizeMessage(latest);
      return {
        id: dm.id,
        timestamp: message?.timestamp ?? new Date(Number((dm.createdAtNs ?? 0n) / 1_000_000n)),
        peerInboxId,
        peerAddress: this.addresses.get(peerInboxId) ?? '',
        consentState: await this.consentOf(dm, peerInboxId),
        latestMessageContent: message?.content ?? '',
        // Opening a chat puts a line in it ("… was added")
        empty: !message || message.kind === 'system',
      };
    } catch (err) {
      console.error('Failed to normalize DM:', err, dm);
      return null;
    }
  }

  /**
   * Whether you accepted a chat, or blocked it. Blocking is of the person too, so a new DM from
   * them (another device's) stays blocked, and one from someone you accepted is accepted.
   */
  private async consentOf(dm: Dm, peerInboxId: string): Promise<ConsentState> {
    const [chat, person] = await Promise.all([
      dm.consentState(),
      this.connected.preferences.getConsentState(ConsentEntityType.InboxId, peerInboxId),
    ]);
    if (chat === ConsentState.Denied || person === ConsentState.Denied) return ConsentState.Denied;
    return chat === ConsentState.Unknown ? person : chat;
  }

  private async toEvent(message: DecodedMessage): Promise<ChatEvent | null> {
    if (isReadReceipt(message)) return null;
    const conversation = await this.connected.conversations.getConversationById(message.conversationId);
    if (!(conversation instanceof Dm)) return null;

    const peerInboxId = await conversation.peerInboxId();
    if (!this.addresses.has(peerInboxId)) await this.normalizeDmConversation(conversation);
    const about = {
      conversationId: message.conversationId,
      peerInboxId,
      peerAddress: this.addresses.get(peerInboxId),
      consentState: await this.consentOf(conversation, peerInboxId),
      self: message.senderInboxId === this.connected.inboxId,
    };

    if (isReaction(message)) {
      const { reference, content, action } = message.content as Reaction;
      return { ...about, type: 'reaction', messageId: reference, inboxId: message.senderInboxId, emoji: shortened(content), added: action !== ReactionAction.Removed };
    }
    return { ...about, type: 'message', message: await this.normalizeMessage(message) };
  }

  private async normalizeMessage(message: DecodedMessage): Promise<NormalizedMessage> {
    const base = {
      id: message.id,
      timestamp: new Date(Number(message.sentAtNs / 1_000_000n)),
      senderInboxId: message.senderInboxId,
      self: message.senderInboxId === this.connected.inboxId,
      conversationId: message.conversationId,
      reactions: this.reactionsOf(message),
    };

    if (isGroupUpdated(message)) return { ...base, kind: 'system', ...await this.describeUpdate(message) };

    if (isReply(message)) {
      const reply = message.content as EnrichedReply;
      return { ...base, ...this.describeContent(message.id, reply.content, message.fallback), quote: await this.quoteOf(reply) };
    }
    return { ...base, ...this.describeContent(message.id, message.content, message.fallback) };
  }

  /** What a message says: its text, or its pictures */
  private describeContent(id: string, content: unknown, fallback: string | undefined): Pick<NormalizedMessage, 'content' | 'kind' | 'attachments'> {
    if (typeof content === 'string') return { kind: 'text', content };

    const files = filesIn(content);
    if (!files.length) return { kind: 'text', content: fallback || '[Unsupported message]' };

    const attachments = files.map((file, index) => this.describeAttachment(`${id}-${index}`, file));
    const pictures = attachments.every(({ mimeType, filename }) => mimeType ? isPicture(mimeType) : isPicture(pictureType(filename)));
    return { kind: 'attachment', attachments, content: pictures ? (files.length > 1 ? 'Pictures' : 'Picture') : 'File' };
  }

  private describeAttachment(key: string, file: Attachment | RemoteAttachment): ChatAttachment {
    this.attachments.set(key, file);
    if ('url' in file) return { key, filename: file.filename, remoteHost: hostOf(file.url) };
    return { key, filename: file.filename, mimeType: file.mimeType };
  }

  /** The message a reply answers (the stream doesn't bring it along) */
  private async quoteOf(reply: EnrichedReply): Promise<ChatQuote> {
    const id = reply.referenceId;
    const quoted = reply.inReplyTo ?? await this.connected.conversations.getMessageById(id).catch(() => undefined);
    if (!quoted) return { id, text: 'A message that isn\'t here' };
    const content = isReply(quoted) ? (quoted.content as EnrichedReply).content : quoted.content;
    const text = typeof content === 'string' ? content : filesIn(content).length ? 'Picture' : quoted.fallback ?? '';
    return { id, senderInboxId: quoted.senderInboxId, text };
  }

  private reactionsOf(message: DecodedMessage): NormalizedMessage['reactions'] {
    return [...(message.reactions ?? [])]
      .sort((a, b) => Number(a.sentAtNs - b.sentAtNs))
      .reduce((reactions, { senderInboxId, content }) => content
        ? applyReaction(reactions, senderInboxId, shortened(content.content), content.action !== ReactionAction.Removed)
        : reactions, [] as NormalizedMessage['reactions']);
  }

  /**
   * XMTP's "X was added by Y". You added them: you started the chat, in this browser. You were added:
   * they started it, or they or another device of yours let this browser in, which look the same, so
   * they only count as starting a chat they created.
   */
  private async describeUpdate(message: DecodedMessage): Promise<Pick<NormalizedMessage, 'content' | 'start'>> {
    const { addedInboxes, initiatedByInboxId } = message.content as GroupUpdated;
    if (!addedInboxes?.length) return { content: 'Chat updated' };

    const me = this.connected.inboxId;
    if (!addedInboxes.some(({ inboxId }) => inboxId === me)) return { content: 'New chat', start: 'you' };
    if (initiatedByInboxId === me) return { content: 'New chat', start: 'joined' };
    const conversation = await this.connected.conversations.getConversationById(message.conversationId);
    return { content: 'New chat', start: conversation?.metadata?.creatorInboxId === initiatedByInboxId ? 'them' : 'joined' };
  }

  /**
   * A message's picture (or other file), ready to show. A remote one is fetched from the site its
   * sender chose, which then sees this browser's IP address: only call it for people you accepted,
   * or when asked to.
   */
  loadAttachment(key: string): Promise<LoadedAttachment> {
    let loading = this.loaded.get(key);
    if (!loading) {
      loading = this.readAttachment(key);
      this.loaded.set(key, loading);
      // Asked again, it's tried again
      loading.catch(() => { if (this.loaded.get(key) === loading) this.loaded.delete(key); });
    }
    return loading;
  }

  isAttachmentLoaded(key: string): boolean {
    return this.loaded.has(key);
  }

  private async readAttachment(key: string): Promise<LoadedAttachment> {
    const session = this.session;
    const file = this.attachments.get(key);
    if (!file) throw new Error('Attachment not found');

    const attachment = 'url' in file ? await this.fetchRemote(file) : file;
    if (session !== this.session) throw new Error('Signed out');

    // By what's in it: some apps don't say, or say wrong
    const mimeType = pictureType(attachment.filename, attachment.content) ?? attachment.mimeType;
    const url = URL.createObjectURL(new Blob([attachment.content as Uint8Array<ArrayBuffer>], { type: mimeType }));
    this.objectUrls.push(url);
    return { url, mimeType, filename: attachment.filename, picture: isPicture(mimeType) };
  }

  private async fetchRemote(file: RemoteAttachment): Promise<Attachment> {
    if (!/^https:\/\//i.test(file.url)) throw new Error('Not a secure address');
    const response = await fetch(file.url, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!response.ok || !response.body) throw new Error(`Could not fetch the attachment: ${response.status}`);

    // Counted as it comes: its size is only what the sender says
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    const reader = response.body.getReader();
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      size += part.value.length;
      if (size > MAX_REMOTE_BYTES) {
        await reader.cancel();
        throw new Error('The attachment is too big');
      }
      chunks.push(part.value);
    }
    return decryptAttachment(new Uint8Array(await new Blob(chunks).arrayBuffer()), file);
  }

  // ---------------------------------------------------------------------------
  // Writing
  // ---------------------------------------------------------------------------

  /**
   * Checks if an address has an XMTP inbox
   * @param address The lowercase Ethereum address to check
   * @throws Error if the check itself fails, so that isn't mistaken for having no inbox
   */
  async canMessage(address: string): Promise<boolean> {
    const identifiers: Identifier[] = [{
      identifier: address,
      identifierKind: IdentifierKind.Ethereum,
    }];
    const response = await this.connected.canMessage(identifiers);
    return response.get(address) ?? false;
  }

  async checkIfUserIsOnNetwork(address: string): Promise<boolean> {
    try {
      return await this.canMessage(address);
    } catch (error) {
      return false;
    }
  }

  /**
   * Creates a new DM conversation with a specified Ethereum address
   * @returns Promise resolving to the conversation ID
   */
  async createConversation(to: string): Promise<string> {
    const conversation = await this.connected.conversations.createDmWithIdentifier({
      identifier: to,
      identifierKind: IdentifierKind.Ethereum,
    });
    return conversation.id;
  }

  /** Sends text, as a reply if there's a message it answers. Sending also accepts a request. */
  async sendText(conversation: NormalizedConversation, text: string, replyTo?: NormalizedMessage | null): Promise<void> {
    const dm = await this.getConversation(conversation.id);
    if (replyTo) await dm.sendReply(this.replyContent(await encodeText(text), replyTo));
    else await dm.sendText(text);
    await this.acceptIfRequest(conversation);
  }

  /** Sends a picture inside the message itself (see preparePicture for how big it can be) */
  async sendPicture(conversation: NormalizedConversation, picture: Attachment, replyTo?: NormalizedMessage | null): Promise<void> {
    const dm = await this.getConversation(conversation.id);
    if (replyTo) await dm.sendReply(this.replyContent(await encodeAttachment(picture), replyTo));
    else await dm.sendAttachment(picture);
    await this.acceptIfRequest(conversation);
  }

  /** Adds your reaction to a message, or takes it off */
  async react(conversation: NormalizedConversation, message: NormalizedMessage, emoji: string, added: boolean): Promise<void> {
    // The message's own DM: these two may have more than one
    const dm = await this.getConversation(message.conversationId);
    await dm.sendReaction({
      reference: message.id,
      referenceInboxId: message.senderInboxId,
      action: added ? ReactionAction.Added : ReactionAction.Removed,
      content: emoji,
      schema: ReactionSchema.Unicode,
    });
    await this.acceptIfRequest(conversation);
  }

  async accept(conversation: NormalizedConversation): Promise<void> {
    await this.setConsent(conversation, ConsentState.Allowed);
  }

  async block(conversation: NormalizedConversation): Promise<void> {
    await this.setConsent(conversation, ConsentState.Denied);
  }

  private async acceptIfRequest(conversation: NormalizedConversation): Promise<void> {
    if (conversation.consentState === ConsentState.Unknown) await this.accept(conversation);
  }

  private async setConsent({ id, peerInboxId }: NormalizedConversation, state: ConsentState): Promise<void> {
    await this.connected.preferences.setConsentStates([
      { entityType: ConsentEntityType.GroupId, entity: id, state },
      { entityType: ConsentEntityType.InboxId, entity: peerInboxId, state },
    ]);
    this.consentChanged$.next();
  }

  private replyContent(content: Awaited<ReturnType<typeof encodeText>>, replyTo: NormalizedMessage) {
    return { content, reference: replyTo.id, referenceInboxId: replyTo.senderInboxId };
  }

  private async getConversation(id: string) {
    const conversation = await this.connected.conversations.getConversationById(id);
    if (!conversation) throw new Error('Conversation not found');
    return conversation;
  }

  /** Signs XMTP's requests: the wallet asks, a burner's key does it on its own */
  private async signerFor(identity: ChatIdentity): Promise<Signer> {
    let sign: (message: string) => Promise<`0x${string}`>;
    if (identity.kind === 'burner') {
      const key = await this.storageSvc.getItem<`0x${string}`>(BURNER_KEY, true);
      if (!key) throw new Error('No burner in this browser');
      const account = privateKeyToAccount(key);
      sign = (message) => account.signMessage({ message });
    } else {
      const walletClient = await this.web3Svc.getActiveWalletClient();
      const account = walletClient.account?.address;
      if (account?.toLowerCase() !== identity.address) throw new Error('No wallet address found');
      sign = (message) => walletClient.signMessage({ account, message });
    }

    return {
      type: 'EOA',
      getIdentifier: () => ({
        identifier: identity.address,
        identifierKind: IdentifierKind.Ethereum,
      }),
      signMessage: async (message: string) => toBytes(await sign(message)),
    };
  }

  /**
   * Creates an encryption key from a passcode and address using PBKDF2
   * @param passcode User's passcode for encryption
   * @param address User's Ethereum address
   * @returns Promise resolving to encryption key as Uint8Array or undefined if no passcode
   */
  private async createEncryptionKeyFromPasscode(passcode: string, address: `0x${string}`): Promise<Uint8Array | undefined> {
    // If no passcode provided, return undefined (no encryption)
    if (!passcode) {
      // Still create and store a salt for tracking user existence
      await this.getOrCreateUserSalt(address);
      return undefined;
    }

    // Get user salt - used for PBKDF2 key derivation
    const salt = await this.createSalt();

    // Derive key from passcode
    const enc = new TextEncoder();
    const keyMaterial = await window.crypto.subtle.importKey(
      'raw', enc.encode(passcode), {name: 'PBKDF2'}, false, ['deriveKey']
    );

    // Generate a strong encryption key directly from the passcode
    const key = await window.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt as Uint8Array<ArrayBuffer>,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      true, // Make key extractable
      ['encrypt', 'decrypt']
    );

    // Export the key as raw bytes to use as dbEncryptionKey
    const keyBytes = await window.crypto.subtle.exportKey('raw', key);
    return new Uint8Array(keyBytes);
  }

  /**
   * Gets the encryption key for an existing user using their passcode
   * @param passcode Passcode for deriving the encryption key
   * @param address User's Ethereum address
   * @returns Promise resolving to encryption key as Uint8Array or undefined if no passcode
   * @throws Error if no XMTP identity exists for the address or key derivation fails
   */
  private async getEncryptionKeyWithPasscode(passcode: string, address: `0x${string}`): Promise<Uint8Array | undefined> {
    // If no passcode provided, return undefined (no encryption)
    if (!passcode) return undefined;

    // Check if user salt exists
    const userSalt = await this.storageSvc.getItem<string>(`user-salt-${address}`, true);
    if (!userSalt) {
      throw new Error('No XMTP identity found for this address. Please create a new identity first.');
    }

    const salt = this.utilSvc.base64ToUint8Array(userSalt);

    // Derive key from passcode
    const enc = new TextEncoder();
    const keyMaterial = await window.crypto.subtle.importKey(
      'raw', enc.encode(passcode), {name: 'PBKDF2'}, false, ['deriveKey']
    );

    // Generate encryption key from the passcode using same parameters
    const key = await window.crypto.subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: salt as Uint8Array<ArrayBuffer>,
        iterations: 100000,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      true,
      ['encrypt', 'decrypt']
    );

    // Export the key as raw bytes
    const keyBytes = await window.crypto.subtle.exportKey('raw', key);
    return new Uint8Array(keyBytes);
  }

  /**
   * Gets or creates a salt for the user's encryption
   * @param address User's Ethereum address
   * @returns Promise resolving to salt as Uint8Array
   */
  private async getOrCreateUserSalt(address: `0x${string}`): Promise<Uint8Array> {
    const userSalt = await this.storageSvc.getItem<string>(`user-salt-${address}`, true);
    if (userSalt) return this.utilSvc.base64ToUint8Array(userSalt);

    const salt = this.createSalt();
    await this.storageSvc.setItem(`user-salt-${address}`, this.utilSvc.uint8ArrayToBase64(salt), true);
    return salt;
  }

  /**
   * Creates a cryptographically secure random salt
   * @returns New random salt as Uint8Array
   */
  private createSalt(): Uint8Array {
    return window.crypto.getRandomValues(new Uint8Array(16));
  }

  /**
   * Gets the stored salt for a user
   * @param address User's Ethereum address
   * @returns Promise resolving to salt as Uint8Array or undefined if no salt exists
   */
  private async getSalt(address: `0x${string}`): Promise<Uint8Array | undefined> {
    const userSalt = await this.storageSvc.getItem<string>(`user-salt-${address}`, true);
    if (userSalt) return this.utilSvc.base64ToUint8Array(userSalt);
    return;
  }

  /**
   * Checks if a user has required encryption parameters stored
   * @param address User's Ethereum address
   * @returns Promise resolving to boolean indicating if salt exists
   */
  async hasStoredUserSalt(address: `0x${string}`): Promise<boolean> {
    const userSalt = await this.getSalt(address);
    return !!userSalt;
  }
}

/** A message's file, ready to show */
export interface LoadedAttachment {
  url: string;
  mimeType: string;
  filename?: string;
  picture: boolean;
}

/** The files a message's content carries: in it, or linked to */
function filesIn(content: unknown): (Attachment | RemoteAttachment)[] {
  if (!content || typeof content !== 'object') return [];
  if ('attachments' in content) return (content as { attachments: RemoteAttachment[] }).attachments;
  if ('url' in content && 'secret' in content) return [content as RemoteAttachment];
  if ('content' in content && 'mimeType' in content) return [content as Attachment];
  return [];
}

/** A reaction is anything its sender likes: an emoji fits in this (some are many characters) */
function shortened(emoji: string): string {
  return emoji.length > 32 ? `${emoji.slice(0, 8)}…` : emoji;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'an unknown site';
  }
}
