import { Injectable, signal } from '@angular/core';

import { WalletProfile } from '@/models/profile';

/**
 * Your own wallet page's profile, while you're on it (once loaded): the side panel's Edit Profile
 * edits it (phones in the panel, desktop in a card in the middle of the page, which the wallet page
 * shows). From anywhere else, Edit Profile goes to your wallet page first.
 */
@Injectable({ providedIn: 'root' })
export class OwnProfileService {
  readonly current = signal<{ address: string, profile: WalletProfile | null } | null>(null);
  /** Desktop: the editor card is open */
  readonly cardOpen = signal(false);
  /**
   * When Edit Profile was pressed elsewhere: the editor opens once your wallet page's profile is
   * in, if that's within 20 seconds (not out of the blue later)
   */
  readonly openPending = signal<number | null>(null);
}
