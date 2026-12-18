import { staticImageUrl } from '@/utils/static-image-url';
import { Component, input, effect, model, untracked, ChangeDetectionStrategy } from '@angular/core';

import { LazyImageModule } from '@/modules/lazy-image.module';

import { Web3Service } from '@/services/web3.service';
import { DataService } from '@/services/data.service';

import { environment } from '@environments/environment';

@Component({
  standalone: true,
  imports: [
    LazyImageModule
],
  selector: 'app-avatar',
  templateUrl: './avatar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./avatar.component.scss']
})
export class AvatarComponent {

  address = input.required<string>();
  src = model<string>('');

  constructor(
    private web3Svc: Web3Service,
    private dataSvc: DataService
  ) {
    effect(async () => {
      const address = this.address();

      if (address === environment.agent.address) {
        untracked(() => this.src.set(`/japhar.png`));
        return;
      }

      // The wallet's own choice first: its ethscriptions.com profile picture
      const profile = await this.dataSvc.fetchWalletProfile(address);
      if (untracked(() => this.address()) !== address) return;
      if (profile?.image) {
        untracked(() => this.src.set(profile.image!));
        return;
      }

      let avatar = await this.web3Svc.getEnsAvatar(address);
      if (avatar) {
        untracked(() => this.src.set(avatar!));
        return;
      }

      avatar = await this.dataSvc.getUserAvatar(address);
      if (avatar) {
        untracked(() => this.src.set(staticImageUrl(environment.staticUrl, avatar)));
        return;
      }
    });
  }

}
