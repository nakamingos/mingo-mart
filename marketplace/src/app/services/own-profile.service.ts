import { Injectable, signal } from '@angular/core';

import { WalletProfile } from '@/models/profile';

/**
 * Your own wallet page's profile, while you're on it: the side panel offers to edit it (phones in
 * the panel, desktop in a card in the middle of the page, which the wallet page shows)
 */
@Injectable({ providedIn: 'root' })
export class OwnProfileService {
  readonly current = signal<{ address: string, profile: WalletProfile | null } | null>(null);
  /** Desktop: the editor card is open */
  readonly cardOpen = signal(false);
}
