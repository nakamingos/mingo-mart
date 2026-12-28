import { Injectable } from '@angular/core';

import { Store } from '@ngrx/store';
import { Actions, createEffect, ofType } from '@ngrx/effects';

import { catchError, concatMap, delay, filter, from, map, mergeMap, of, switchMap, tap, withLatestFrom } from 'rxjs';

import { Web3Service } from '@/services/web3.service';
import { UtilService } from '@/services/util.service';
import { StorageService } from '@/services/storage.service';
import { DataService } from '@/services/data.service';

import { GlobalState, Notification } from '@/models/global-state';
import { Event } from '@/models/db';

import { selectNotifHoverState, selectNotifications } from '../notification/notification.selectors';
import { selectCurrentBlock, selectWalletAddress } from '../app/app-state.selectors';

import { setCurrentBlock, setWalletAddress } from '../app/app-state.actions';
import { removeNotification, setNotifications, upsertNotification } from '../notification/notification.actions';

import { environment } from '@environments/environment';


@Injectable()
export class NotificationEffects {

  migrateNotifications$ = createEffect(() => this.actions$.pipe(
    ofType(setWalletAddress),
    switchMap((action) => {
      const address = action.walletAddress?.toLowerCase();
      const key = `MingoMart_notifs__${environment.chainId}__${address}`;
      return from(this.storageSvc.getItem<Notification[]>(key, true)).pipe(map(res => res || []));
    }),
    map((notifications) => setNotifications({ notifications })),
  ));

  // Restoring a wallet may resume a read, never a signature. Ignore a late
  // response if the wallet or the transaction occupying this card changed.
  resumePending$ = createEffect(() => this.actions$.pipe(
    ofType(setNotifications),
    withLatestFrom(this.store.select(selectWalletAddress)),
    switchMap(([{ notifications }, owner]) => from(notifications).pipe(
      filter(txn => !!owner && txn.type === 'pending' && !!txn.hash),
      mergeMap(txn => from(this.web3Svc.pollReceipt(txn.hash!)).pipe(
        map((receipt): Notification => ({ ...txn, type: 'complete', hash: receipt.transactionHash, detail: undefined })),
        catchError(detail => of<Notification>({ ...txn, type: 'error', detail })),
        withLatestFrom(this.store.select(selectWalletAddress), this.store.select(selectNotifications)),
        filter(([, address, current]) => address === owner && current.some(card =>
          card.id === txn.id && card.type === 'pending' && card.hash === txn.hash && !card.dismissed)),
        map(([notification]) => upsertNotification({ notification })),
      ), 4),
    )),
  ));

  persistNotifications$ = createEffect(() => this.actions$.pipe(
    ofType(removeNotification, upsertNotification),
    withLatestFrom(this.store.select(selectNotifications), this.store.select(selectWalletAddress)),
    concatMap(([, notifications, address]) => {
      const key = `MingoMart_notifs__${environment.chainId}__${address}`;
      return from(this.storageSvc.setItem(
        key,
        notifications.filter(txn => txn.type === 'complete' || txn.type === 'event'
          || (address && txn.type === 'pending' && txn.hash && !txn.dismissed && txn.function !== 'profile')),
        true
      ));
    }),
  ), { dispatch: false });

  /**
   * Removes a complete notification after 5 seconds, unless the mouse is over it. Errors stay until
   * they're closed, so there's time to read them. mergeMap gives each notification its own timer:
   * another notification updating meanwhile doesn't cancel it.
   */
  autoDismissComplete$ = createEffect(() => this.actions$.pipe(
    ofType(upsertNotification),
    filter((action) => action.notification.type === 'complete'),
    mergeMap((action) => of(action).pipe(
      delay(5000),
      withLatestFrom(this.store.select(selectNotifHoverState), this.store.select(selectNotifications)),
      tap(([action, notifHoverState, notifications]) => {
        const { id, hash } = action.notification;
        // The card may have been reused since (a new action on the same item): leave that alone
        const current = notifications.find((txn: Notification) => txn.id === id);
        if (current?.type !== 'complete' || current.hash !== hash) return;

        if (!notifHoverState[id]) this.store.dispatch(removeNotification({ txId: id }));
      }),
    )),
  ), { dispatch: false });

  onBlockNumber$ = createEffect(() => this.actions$.pipe(
    ofType(setCurrentBlock),
    withLatestFrom(this.store.select(selectWalletAddress)),
    switchMap(([action, address]) => {
      const currentBlock = action.currentBlock;
      const storedBlock = localStorage.getItem(`MingoMart_currentBlock_${environment.chainId}`);
      // console.log({currentBlock, storedBlock}, currentBlock - Number(storedBlock));
      if (address && storedBlock && (currentBlock - Number(storedBlock)) > 0) {
        return this.dataSvc.fetchMissedEvents(address, Number(storedBlock)).pipe(
          tap((events) => {
            // console.log('missed events', events);
            for (const event of events) this.checkEventForPurchaseFromUser(event, address);
          }),
          catchError((err) => of([])),
        );
      }
      return of([]);
    }),
    withLatestFrom(this.store.select(selectCurrentBlock)),
    tap(([_, blockNumber]) => localStorage.setItem(`MingoMart_currentBlock_${environment.chainId}`, JSON.stringify(blockNumber))),
  ), { dispatch: false });

  constructor(
    private store: Store<GlobalState>,
    private actions$: Actions,
    private dataSvc: DataService,
    private web3Svc: Web3Service,
    private utilSvc: UtilService,
    private storageSvc: StorageService
  ) {}

  checkEventForPurchaseFromUser(event: Event, userAddress: string) {
    if (!userAddress) return;
    if (event.type === 'HashBought' && event.from.toLowerCase() === userAddress?.toLowerCase()) {
      // This item was bought FROM the active user.
      // We can notify them of this purchase
      this.store.dispatch(upsertNotification({
        notification: {
          id: this.utilSvc.createIdFromString('purchased' + event.hashId + event.txHash),
          timestamp: Date.now(),
          type: 'event',
          function: 'purchased',
          hashId: event.hashId!,
          tokenId: event.tokenId,
          hash: event.txHash,
          isNotification: true,
          detail: event,
          value: Number(this.web3Svc.weiToEth(event.value)),
        }
      }));
    }
  }
}
