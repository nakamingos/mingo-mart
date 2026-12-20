import { Injectable, signal } from '@angular/core';

import { WalletProfile } from '@/models/profile';

/**
 * Your own wallet page's profile, while you're on it: on phones the side panel offers to edit it
 * (desktop edits it on the page)
 */
@Injectable({ providedIn: 'root' })
export class OwnProfileService {
  readonly current = signal<{ address: string, profile: WalletProfile | null } | null>(null);
}
