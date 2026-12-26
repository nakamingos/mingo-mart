import { ChangeDetectionStrategy, Component, effect, input, output, signal, untracked } from '@angular/core';

import { ChatService, LoadedAttachment } from '@/services/chat.service';
import { ChatAttachment } from '@/models/chat';

/**
 * A picture in a message (or another kind of file, which can only be saved). One its sender linked
 * to instead waits to be tapped unless autoLoad is set: whoever hosts it sees who fetches it.
 */
@Component({
  selector: 'app-chat-attachment',
  standalone: true,
  templateUrl: './chat-attachment.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './chat-attachment.component.scss'
})
export class ChatAttachmentComponent {

  attachment = input.required<ChatAttachment>();
  /** Fetch it without being asked, even from someone else's site */
  autoLoad = input(false);

  /** Its picture is up, at its full height */
  shown = output<void>();

  file = signal<LoadedAttachment | null>(null);
  /** Pixel art, by its size: enlarged with hard edges */
  small = signal(false);
  state = signal<'waiting' | 'loading' | 'failed'>('waiting');

  constructor(private chatSvc: ChatService) {
    effect(() => {
      const { key, remoteHost } = this.attachment();
      if (!remoteHost || this.autoLoad() || this.chatSvc.isAttachmentLoaded(key)) untracked(() => this.load());
    });
  }

  onLoad(event: Event): void {
    const { naturalWidth, naturalHeight } = event.target as HTMLImageElement;
    this.small.set(Math.max(naturalWidth, naturalHeight) <= 128);
    this.shown.emit();
  }

  async load(): Promise<void> {
    if (this.file() || this.state() === 'loading') return;
    this.state.set('loading');
    try {
      this.file.set(await this.chatSvc.loadAttachment(this.attachment().key));
    } catch (error) {
      console.warn('Could not load a chat attachment', error);
      this.state.set('failed');
    }
  }
}
