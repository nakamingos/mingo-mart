import { Injectable, signal } from '@angular/core';

@Injectable({ providedIn: 'root' })
export class PwaUpdateService {
  readonly needsReload = signal(false);
  readonly refreshing = signal(false);

  private registration?: ServiceWorkerRegistration;
  private reloadTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    window.addEventListener('vite:preloadError', () => this.needsReload.set(true));
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;

    const workers = navigator.serviceWorker;
    let previousController = workers.controller;
    workers.addEventListener('controllerchange', () => {
      if (this.refreshing()) {
        this.reloadPage();
      } else if (previousController) {
        this.needsReload.set(true);
      }
      previousController = workers.controller;
    });

    void workers.register('/sw.js').then(registration => {
      this.registration = registration;
      this.checkWaitingWorker(registration);
      registration.addEventListener('updatefound', () => {
        registration.installing?.addEventListener('statechange', () => this.checkWaitingWorker(registration));
      });

      // Long-lived tabs may never navigate again. Check when the user comes back and periodically.
      const check = () => { void registration.update().catch(() => {}); };
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') check();
      });
      setInterval(check, 5 * 60 * 1000);
    }).catch(error => console.warn('Service worker registration failed', error));
  }

  reload(): void {
    if (this.refreshing()) return;
    this.refreshing.set(true);
    const waiting = this.registration?.waiting;
    if (!waiting) {
      this.reloadPage();
      return;
    }
    this.reloadTimer = setTimeout(() => this.reloadPage(), 5000);
    waiting.postMessage({ type: 'SKIP_WAITING' });
  }

  private checkWaitingWorker(registration: ServiceWorkerRegistration): void {
    if (registration.waiting && navigator.serviceWorker.controller) this.needsReload.set(true);
  }

  private reloadPage(): void {
    clearTimeout(this.reloadTimer);
    window.location.reload();
  }
}
