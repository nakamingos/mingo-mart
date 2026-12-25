import { Component, DestroyRef, NgZone, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, DecimalPipe, NgTemplateOutlet } from '@angular/common';

import { Store } from '@ngrx/store';
import { GlobalState } from '@/models/global-state';
import * as appStateSelectors from '@/state/app/app-state.selectors';

import { GasService } from '@/services/gas.service';

import { combineLatest, firstValueFrom, map } from 'rxjs';

import { ChatComponent } from '@/components/chat/chat.component';
import { LoggerComponent } from '@/components/logger/logger.component';

import { setLogsActive } from '@/state/indexer-logs/indexer-logs.actions';
import { setChat } from '@/state/chat/chat.actions';

import { selectLogsActive } from '@/state/indexer-logs/indexer-logs.selectors';
import { selectChat, selectUnreadCount } from '@/state/chat/chat.selectors';

import { environment } from '@environments/environment';
import { TooltipDirective } from '@/directives/tooltip.directive';

@Component({
  selector: 'app-status-bar',
  standalone: true,
  imports: [TooltipDirective, 
    AsyncPipe,
    DecimalPipe,
    NgTemplateOutlet,

    ChatComponent,
    LoggerComponent
  ],
  templateUrl: './status-bar.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './status-bar.component.scss',
})
export class StatusBarComponent {

  blocks$ = combineLatest([
    this.store.select(appStateSelectors.selectCurrentBlock),
    this.store.select(appStateSelectors.selectIndexerBlock),
  ]);

  chain = environment.chainId;

  levels: any = {
    0: 'sync',
    1: 'behind1',
    2: 'behind2',
    3: 'behind3'
  };

  config$ = this.store.select(appStateSelectors.selectConfig);
  chatActive$ = this.store.select(selectChat).pipe(map(({ active }) => active));
  logsActive$ = this.store.select(selectLogsActive);
  unreadCount$ = this.store.select(selectUnreadCount);

  constructor(
    private store: Store<GlobalState>,
    public gasSvc: GasService
  ) {
    // Outside Angular: on every scroll event, it would check the whole site for changes.
    // Setting showTop still updates the bar.
    const onScroll = () => this.onScroll();
    inject(NgZone).runOutsideAngular(() => window.addEventListener('scroll', onScroll, { passive: true }));
    inject(DestroyRef).onDestroy(() => window.removeEventListener('scroll', onScroll));
  }

  /** Shown once the page is scrolled down a screen */
  showTop = signal(false);

  /**
   * Shown once the page is scrolled down a screen, or on phones as soon as the home page's Live panel
   * comes into view
   */
  private onScroll(): void {
    const scrolled = window.scrollY;
    const livePanel = window.matchMedia('(max-width: 800px)').matches
      ? document.querySelector('app-activity-panel')
      : null;
    const panelInView = !!livePanel && scrolled > 0 && livePanel.getBoundingClientRect().top < window.innerHeight;
    this.showTop.set(scrolled > window.innerHeight || panelInView);
  }

  toTop(): void {
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: reduce ? 'auto' : 'smooth' });
  }

  async expandCollapse() {
    const expanded = await firstValueFrom(this.logsActive$);
    this.store.dispatch(setLogsActive({ logsActive: !expanded }));
  }

  async toggleChat() {
    const active = await firstValueFrom(this.chatActive$);
    this.store.dispatch(setChat({ active: !active }));
  }
}
