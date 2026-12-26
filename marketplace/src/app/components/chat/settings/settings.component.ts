import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';

import { Store } from '@ngrx/store';

import { ChatInstallation, ChatService, XMTP_MAX_INSTALLATIONS } from '@/services/chat.service';
import { GlobalState } from '@/models/global-state';

import { DeviceListComponent } from '@/components/chat/device-list/device-list.component';

import { selectChatIdentity } from '@/state/chat/chat.selectors';
import { setChatSettingsOpen, signOutOfChat } from '@/state/chat/chat.actions';

/** The signed-in inbox: the devices it's on, syncing all its chats, and deleting a burner */
@Component({
  selector: 'app-chat-settings',
  standalone: true,
  imports: [DeviceListComponent],
  templateUrl: './settings.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './settings.component.scss'
})
export class SettingsComponent {

  identity = toSignal(this.store.select(selectChatIdentity), { initialValue: null });

  maxDevices = XMTP_MAX_INSTALLATIONS;
  devices = signal<{ inboxId: string, currentId: string | undefined, installations: ChatInstallation[] } | null>(null);
  devicesFailed = signal(false);
  /** Devices picked to remove */
  selected = signal<ReadonlySet<string>>(new Set());
  removing = signal(false);
  removeError = signal<string | null>(null);

  syncState = signal<'idle' | 'syncing' | 'done' | 'failed'>('idle');

  /** Asked to delete the burner: waiting to be told again */
  deletingBurner = signal(false);

  constructor(
    private store: Store<GlobalState>,
    private chatSvc: ChatService,
  ) {
    this.loadDevices();
  }

  back(): void {
    this.store.dispatch(setChatSettingsOpen({ open: false }));
  }

  async loadDevices(): Promise<void> {
    this.devicesFailed.set(false);
    try {
      this.devices.set(await this.chatSvc.devices());
    } catch (error) {
      console.warn('Could not load the XMTP devices', error);
      this.devicesFailed.set(true);
    }
  }

  async removeDevices(): Promise<void> {
    const devices = this.devices();
    const identity = this.identity();
    if (!devices || !identity || !this.selected().size || this.removing()) return;

    this.removeError.set(null);
    this.removing.set(true);
    try {
      const picked = devices.installations.filter(({ id }) => this.selected().has(id) && id !== devices.currentId);
      await this.chatSvc.revokeInstallations(identity, devices.inboxId, picked);
      this.selected.set(new Set());
      // Without waiting for the network to catch up
      this.devices.set({ ...devices, installations: devices.installations.filter((device) => !picked.includes(device)) });
    } catch (error) {
      console.error('Error removing XMTP devices', error);
      const text = String((error as { shortMessage?: string })?.shortMessage ?? (error as Error)?.message ?? error);
      this.removeError.set(/reject|denied|cancel/i.test(text) ? 'You cancelled the signature.' : `Couldn't remove them. Try again.`);
    }
    this.removing.set(false);
  }

  async sync(): Promise<void> {
    if (this.syncState() === 'syncing') return;
    this.syncState.set('syncing');
    try {
      await this.chatSvc.syncEverything();
      this.syncState.set('done');
    } catch (error) {
      console.error('Could not sync the chats', error);
      this.syncState.set('failed');
    }
  }

  deleteBurner(): void {
    this.store.dispatch(signOutOfChat({ deleteBurner: true }));
  }
}
