import { ChangeDetectionStrategy, Component, input, model } from '@angular/core';
import { DatePipe } from '@angular/common';

import { ChatInstallation } from '@/services/chat.service';

/** The browsers and apps an XMTP inbox is on, to pick some to remove */
@Component({
  selector: 'app-device-list',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './device-list.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './device-list.component.scss'
})
export class DeviceListComponent {

  devices = input.required<ChatInstallation[]>();
  /** This browser, if it's one of them: it can't be picked */
  currentId = input<string | undefined>();
  disabled = input(false);

  selected = model<ReadonlySet<string>>(new Set());

  toggle(id: string): void {
    this.selected.update((selected) => {
      const next = new Set(selected);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
}
