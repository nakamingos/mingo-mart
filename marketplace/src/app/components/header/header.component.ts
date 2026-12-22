import { Component, ElementRef, OnInit, ViewChild, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router, RouterModule } from '@angular/router';

import { Store } from '@ngrx/store';

import { MenuComponent } from '@/components/menu/menu.component';
import { SearchComponent } from '@/components/search/search.component';
import { CollectionsDropdownComponent } from '@/components/collections-dropdown/collections-dropdown.component';

import { Web3Service } from '@/services/web3.service';
import { OwnProfileService } from '@/services/own-profile.service';

import { Subject, map, tap, withLatestFrom } from 'rxjs';

import { WalletAddressDirective } from '@/directives/wallet-address.directive';
import { FormatCashPipe } from '@/pipes/format-cash.pipe';

import { GlobalState } from '@/models/global-state';

import * as appStateSelectors from '@/state/app/app-state.selectors';
import * as notificationSelectors from '@/state/notification/notification.selectors';
import * as dataStateSelectors from '@/state/data/data-state.selectors';

import * as appStateActions from '@/state/app/app-state.actions';

import { environment } from '@environments/environment';
import { LazyImageModule } from '@/modules/lazy-image.module';

@Component({
  standalone: true,
  imports: [
    CommonModule,
    RouterModule,
    LazyImageModule,

    SearchComponent,
    CollectionsDropdownComponent,
    MenuComponent,

    WalletAddressDirective,
  ],
  selector: 'app-header',
  templateUrl: './header.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['./header.component.scss']
})

export class HeaderComponent {

  connected$ = this.store.select(appStateSelectors.selectConnected);
  walletAddress$ = this.store.select(appStateSelectors.selectWalletAddress);
  hasWithdrawal$ = this.store.select(appStateSelectors.selectHasWithdrawal);
  userPoints$ = this.store.select(appStateSelectors.selectUserPoints);
  activeMultiplier$ = this.store.select(appStateSelectors.selectActiveMultiplier);
  activeCollection$ = this.store.select(dataStateSelectors.selectActiveCollection);
  menuActive$ = this.store.select(appStateSelectors.selectMenuActive);
  theme$ = this.store.select(appStateSelectors.selectTheme);
  notifications$ = this.store.select(notificationSelectors.selectNotifications).pipe(
    map((res) => res.filter((tx) => !tx.dismissed && tx.isNotification).length),
  );

  toggleTheme$ = new Subject<void>();
  toggleMenu$ = new Subject<void>();
  /** Connect: opens the connect window, or closes it when it's the one already open */
  toggleConnect$ = new Subject<void>();

  isStandaloneMarket = environment.standalone;

  closeMenu(): void {
    this.store.dispatch(appStateActions.setMenuActive({ menuActive: false }));
  }

  /**
   * Your address: your wallet page, or on it already (by address, or by ENS once its profile is
   * in), the side panel opened or closed
   */
  addressClick(event: MouseEvent, address: string): void {
    const path = decodeURIComponent(this.router.url.split(/[?#]/)[0]).replace(/^\/|\/$/g, '').toLowerCase();
    const onOwnPage = path === address.toLowerCase() || !!this.ownProfileSvc.current();
    // A new tab or window (cmd/ctrl/shift-click) still opens the page
    if (!onOwnPage || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) {
      this.closeMenu();
      return;
    }
    event.preventDefault();
    this.toggleMenu$.next();
  }

  constructor(
    private store: Store<GlobalState>,
    public web3Svc: Web3Service,
    private router: Router,
    private ownProfileSvc: OwnProfileService,
  ) {
    this.toggleTheme$.pipe(
      withLatestFrom(this.theme$),
      tap(([click, theme]) => {
        const newTheme = theme === 'dark' ? 'light' : 'dark';
        this.store.dispatch(appStateActions.setTheme({ theme: newTheme }));
      }),
    ).subscribe();

    this.toggleMenu$.pipe(
      withLatestFrom(this.menuActive$),
      tap(([click, menuActive]) => {
        // console.log('menuActive', menuActive);
        this.store.dispatch(appStateActions.setMenuActive({ menuActive: !menuActive }));
      })
    ).subscribe();

    this.toggleConnect$.pipe(
      withLatestFrom(this.menuActive$, this.store.select(appStateSelectors.selectActiveMenuNav)),
      tap(([click, menuActive, menuNav]) => {
        if (menuActive && menuNav === 'connect') {
          this.store.dispatch(appStateActions.setMenuActive({ menuActive: false }));
        } else {
          this.web3Svc.connect();
        }
      })
    ).subscribe();
  }
}
