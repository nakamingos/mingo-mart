import { Component, computed, effect, ElementRef, HostListener, OnDestroy, signal, untracked, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { RouterLink } from '@angular/router';

import { Store } from '@ngrx/store';
import { map } from 'rxjs';

import { ChatService } from '@/services/chat.service';

import { GlobalState } from '@/models/global-state';
import { ChatStart, NormalizedConversation, NormalizedMessage } from '@/models/chat';

import { AvatarComponent } from '@/components/avatar/avatar.component';
import { ChatAttachmentComponent } from '@/components/chat/chat-attachment/chat-attachment.component';
import { MessageMenuComponent } from '@/components/chat/message-menu/message-menu.component';
import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { TooltipDirective } from '@/directives/tooltip.directive';

import { selectActiveConversation, selectChatConnected, selectChatIdentity } from '@/state/chat/chat.selectors';
import { setActiveConversation, setChat, setChatTab } from '@/state/chat/chat.actions';
import { selectActiveCollection } from '@/state/data/data-state.selectors';

import { chatTabOf } from '@/utils/chat';
import { PICTURE_TYPES, PictureError, PreparedPicture, preparePicture } from '@/utils/chat-picture';

/** Someone's messages this close together are under one name */
const GROUP_MS = 5 * 60 * 1000;

const LONG_PRESS_MS = 450;

/** A message as it's laid out: the first of a day has the date above it, the first of a group a name */
interface Row {
  message: NormalizedMessage;
  day: string | null;
  start?: ChatStart;
  first: boolean;
}

@Component({
  selector: 'app-conversation',
  standalone: true,
  imports: [
    TooltipDirective,
    DatePipe,
    RouterLink,

    ReactiveFormsModule,

    WalletAddressDirective,
    AvatarComponent,
    ChatAttachmentComponent,
    MessageMenuComponent,
  ],
  templateUrl: './conversation.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './conversation.component.scss'
})
export class ConversationComponent implements OnDestroy {

  messages = viewChild<ElementRef<HTMLDivElement>>('messages');
  textInput = viewChild<ElementRef<HTMLInputElement>>('textInput');

  conversation = toSignal(this.store.select(selectActiveConversation), { initialValue: null });
  identity = toSignal(this.store.select(selectChatIdentity), { initialValue: null });
  inboxId = toSignal(this.store.select(selectChatConnected).pipe(map(({ activeInboxId }) => activeInboxId)));
  activeSlug = toSignal(this.store.select(selectActiveCollection).pipe(map((collection) => collection?.slug)));

  /** Accepted, a request, or blocked. An empty one someone else opened can be written in. */
  status = computed(() => {
    const conversation = this.conversation();
    return conversation && (chatTabOf(conversation) ?? 'messages');
  });

  rows = computed<Row[]>(() => {
    const all = this.conversation()?.messages ?? [];
    // Only the first line about how the chat got here: a copy of the chat the other person started
    // too, which XMTP merges into it, has another
    const start = all.find((message) => message.start);
    const messages = all.filter((message) => !message.start || message === start);
    return messages.map((message, index) => {
      const previous = messages[index - 1];
      const newDay = previous?.timestamp.toDateString() !== message.timestamp.toDateString();
      return {
        message,
        // Messages before it: the chat was already going
        start: message.start === 'them' && index ? 'joined' : message.start,
        day: newDay ? dayName(message.timestamp) : null,
        first: newDay
          || previous.kind === 'system'
          || previous.senderInboxId !== message.senderInboxId
          || message.timestamp.getTime() - previous.timestamp.getTime() > GROUP_MS,
      };
    });
  });

  messageInput: FormControl<string | null> = new FormControl(null);
  pictureTypes = PICTURE_TYPES.join(',');

  /** The ⋯ menu is open */
  menuOpen = signal(false);
  syncing = signal(false);
  /** The message whose menu is open */
  selected = signal<NormalizedMessage | null>(null);
  replyingTo = signal<NormalizedMessage | null>(null);
  /** A picture waiting to be sent, and its preview */
  picture = signal<(PreparedPicture & { url: string }) | null>(null);
  /** A file is being dragged over the chat */
  dropping = signal(false);
  sending = signal(false);
  error = signal<string | null>(null);
  /** The message a tapped quote jumped to, for a moment */
  jumpedTo = signal<string | null>(null);

  /** Showing the newest message: kept there as more come in and pictures load */
  private atBottom = true;
  private lastMessageId: string | undefined;
  private longPress?: ReturnType<typeof setTimeout>;

  constructor(
    private store: Store<GlobalState>,
    private chatSvc: ChatService,
  ) {
    // Down to a new message if the newest was showing, or it's yours. Not for reactions.
    effect(() => {
      const last = this.rows().at(-1)?.message;
      if (!last) return;
      // Older ones came in above
      if (last.id === this.lastMessageId) return void setTimeout(() => this.keepAtBottom());
      if (!this.lastMessageId || last.self) this.atBottom = true;
      this.lastMessageId = last.id;
      setTimeout(() => this.keepAtBottom());
    });

    // Shorter when an error or a reply shows above the message box: still at the newest message
    effect((onCleanup) => {
      const list = this.messages()?.nativeElement;
      if (!list) return;
      const resized = new ResizeObserver(() => this.keepAtBottom());
      resized.observe(list);
      onCleanup(() => resized.disconnect());
    });

    // The menu's message as it is now: its reactions may have changed
    effect(() => {
      const messages = this.conversation()?.messages;
      untracked(() => {
        const id = this.selected()?.id;
        if (id) this.selected.set(messages?.find((message) => message.id === id) ?? null);
      });
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.longPress);
    this.removePicture();
  }

  goBack() {
    this.store.dispatch(setChat({ active: true }));
    this.store.dispatch(setActiveConversation({ conversation: null }));
  }

  // ---- The chat itself

  async sync(conversation: NormalizedConversation) {
    if (this.syncing()) return;
    this.syncing.set(true);
    await this.attempt(() => this.chatSvc.syncConversation(conversation.id), `Couldn't sync this chat. Try again.`);
    this.syncing.set(false);
    this.menuOpen.set(false);
  }

  async accept(conversation: NormalizedConversation) {
    if (await this.attempt(() => this.chatSvc.accept(conversation), `Couldn't do that. Try again.`)) {
      this.store.dispatch(setChatTab({ tab: 'messages' }));
    }
  }

  async block(conversation: NormalizedConversation) {
    this.menuOpen.set(false);
    if (await this.attempt(() => this.chatSvc.block(conversation), `Couldn't block them. Try again.`)) this.goBack();
  }

  // ---- Messages

  /** How a quote's author is named: you, or them */
  isSelf(inboxId: string | undefined): boolean {
    return !!inboxId && inboxId === this.inboxId();
  }

  reactedByMe(inboxIds: string[]): boolean {
    return inboxIds.includes(this.inboxId() ?? '');
  }

  async toggleReaction(conversation: NormalizedConversation, message: NormalizedMessage, emoji: string) {
    this.selected.set(null);
    // Reacting would accept or go to someone you blocked
    if (this.status() === 'blocked') return;
    const mine = message.reactions.some((reaction) => reaction.emoji === emoji && this.reactedByMe(reaction.inboxIds));
    await this.attempt(() => this.chatSvc.react(conversation, message, emoji, !mine), `Couldn't react. Try again.`);
  }

  reply(message: NormalizedMessage) {
    this.selected.set(null);
    this.replyingTo.set(message);
    this.textInput()?.nativeElement.focus();
  }

  async savePictures(message: NormalizedMessage) {
    this.selected.set(null);
    await this.attempt(async () => {
      for (const { key } of message.attachments ?? []) {
        const { url, filename, mimeType } = await this.chatSvc.loadAttachment(key);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename || `picture.${mimeType.split('/')[1]}`;
        link.click();
      }
    }, `Couldn't save it. Try again.`);
  }

  jumpTo(id: string) {
    const list = this.messages()?.nativeElement;
    const target = list?.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);
    if (!list || !target) return;
    // (Not scrollIntoView, which can scroll the page behind the chat too)
    const top = target.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    list.scrollTo({ top: top - (list.clientHeight - target.offsetHeight) / 2 });
    this.jumpedTo.set(id);
    setTimeout(() => this.jumpedTo.update((current) => current === id ? null : current), 1200);
  }

  /** Touch screens: holding a message opens its menu (they can't hover over it) */
  startPress(event: PointerEvent, message: NormalizedMessage) {
    this.endPress();
    if (event.pointerType === 'mouse') return;
    this.longPress = setTimeout(() => this.openMenu(message), LONG_PRESS_MS);
  }

  endPress() {
    clearTimeout(this.longPress);
  }

  /** Android's own long press menu; a mouse's right click keeps the browser's */
  onContextMenu(event: Event, message: NormalizedMessage) {
    if (matchMedia('(hover: hover)').matches) return;
    event.preventDefault();
    this.openMenu(message);
  }

  openMenu(message: NormalizedMessage) {
    this.endPress();
    if (this.status() === 'blocked') return;
    this.selected.set(message);
  }

  // ---- Writing

  async send(event: Event, conversation: NormalizedConversation) {
    event.preventDefault();
    const text = this.messageInput.value?.trim();
    const picture = this.picture();
    if (this.sending() || (!text && !picture)) return;

    this.sending.set(true);
    // What's sent is taken out of the form; what isn't stays, to try again
    await this.attempt(async () => {
      if (picture) {
        const { filename, mimeType, content } = picture;
        await this.chatSvc.sendPicture(conversation, { filename, mimeType, content }, this.replyingTo());
        this.removePicture();
        this.replyingTo.set(null);
      }
      if (text) {
        await this.chatSvc.sendText(conversation, text, this.replyingTo());
        this.messageInput.setValue(null);
        this.replyingTo.set(null);
      }
      if (this.status() === 'requests') this.store.dispatch(setChatTab({ tab: 'messages' }));
    }, `Couldn't send it. Try again.`);
    this.sending.set(false);
  }

  onPick(event: Event) {
    const input = event.target as HTMLInputElement;
    this.attach(input.files?.[0]);
    // So the same one can be picked again
    input.value = '';
  }

  onPaste(event: ClipboardEvent) {
    const file = [...event.clipboardData?.files ?? []].find(({ type }) => type.startsWith('image/'));
    if (!file) return;
    event.preventDefault();
    this.attach(file);
  }

  @HostListener('dragover', ['$event'])
  onDragOver(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    if (this.status() !== 'blocked') this.dropping.set(true);
  }

  @HostListener('dragleave', ['$event'])
  onDragLeave(event: DragEvent) {
    const into = event.relatedTarget as Node | null;
    if (!into || !(event.currentTarget as Node).contains(into)) this.dropping.set(false);
  }

  @HostListener('drop', ['$event'])
  onDrop(event: DragEvent) {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    this.dropping.set(false);
    this.attach(event.dataTransfer.files[0]);
  }

  /** Gets a picture ready and shows it above the message, to send or take off */
  private async attach(file: File | undefined) {
    if (!file || !this.conversation() || this.status() === 'blocked') return;
    this.error.set(null);
    try {
      const picture = await preparePicture(file);
      this.removePicture();
      this.picture.set({ ...picture, url: URL.createObjectURL(new Blob([picture.content], { type: picture.mimeType })) });
      this.textInput()?.nativeElement.focus();
    } catch (error) {
      if (!(error instanceof PictureError)) console.error('Could not read the picture', error);
      this.error.set(error instanceof PictureError ? error.message : `Couldn't read that picture.`);
    }
  }

  removePicture() {
    const picture = this.picture();
    if (picture) URL.revokeObjectURL(picture.url);
    this.picture.set(null);
  }

  /** Runs it, showing the error if it fails */
  private async attempt(run: () => Promise<void>, error: string): Promise<boolean> {
    this.error.set(null);
    try {
      await run();
      return true;
    } catch (reason) {
      console.error(error, reason);
      this.error.set(error);
      return false;
    }
  }

  // ---- Scrolling

  onScroll() {
    this.endPress();
    const list = this.messages()?.nativeElement;
    if (list) this.atBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  }

  keepAtBottom() {
    const list = this.messages()?.nativeElement;
    if (list && this.atBottom) list.scrollTop = list.scrollHeight;
  }
}

/** "Today", "Yesterday", "Dec 26", or "Dec 26, 2025" */
function dayName(date: Date): string {
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  const year = date.getFullYear() === now.getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year });
}
