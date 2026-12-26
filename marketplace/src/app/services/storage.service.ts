import { Injectable } from '@angular/core';
import { createInstance } from 'localforage';

import { environment } from '@environments/environment';

/** The databases' names until Dec 2026 (see moveFromOldNames) */
const OLD_NAME = 'ethereum-phunks';
const OLD_PERMANENT_NAME = 'ethereum-phunks-permanent';
const MOVED_KEY = 'MingoMart_storageMoved';

@Injectable({
  providedIn: 'root'
})
export class StorageService {

  private storage: LocalForage = createInstance({
    name: 'mingo-mart',
    version: Number(environment.version.split('.').join('')),
  });

  private permanentStorage: LocalForage = createInstance({
    name: 'mingo-mart-permanent',
  });

  /** Everything permanent waits for this, so nothing is read before it's been moved */
  private moved = this.moveFromOldNames();

  constructor() {

    // Clear old versions of the database
    this.removeOldVersions();
  }

  /**
   * Copies what this browser saved under the old name (notifications, unread chats, the salt that
   * unlocks its chat data) to the new one, once. The old copy stays: a copy that's cut short is
   * finished on the next visit. Can go once people have had a few months to come back (added Dec
   * 2026); whoever hasn't by then has to set up chat again.
   */
  private async moveFromOldNames(): Promise<void> {
    try {
      if (localStorage.getItem(MOVED_KEY)) return;

      // Opening a database makes it, so only open the old one if it's there (or the browser can't say)
      const databases = await indexedDB.databases?.();
      if (!databases || databases.some(({ name }) => name === OLD_PERMANENT_NAME)) {
        const old = createInstance({ name: OLD_PERMANENT_NAME });
        const have = new Set(await this.permanentStorage.keys());
        for (const key of await old.keys()) {
          if (!have.has(key)) await this.permanentStorage.setItem(key, await old.getItem(key));
        }
      }

      // Only downloads that are fetched again, megabytes of them
      indexedDB.deleteDatabase(OLD_NAME);
      localStorage.setItem(MOVED_KEY, '1');
    } catch (error) {
      console.error('Could not move saved data to its new name', error);
    }
  }

  private async storageFor(permanent: boolean): Promise<LocalForage> {
    if (!permanent) return this.storage;
    await this.moved;
    return this.permanentStorage;
  }

  async getItem<T>(key: string, permanent: boolean = false): Promise<T | null> {
    return await (await this.storageFor(permanent)).getItem(permanent ? key : `${key}:${environment.version}`);
  }

  async setItem<T>(key: string, value: T, permanent: boolean = false): Promise<T> {
    return await (await this.storageFor(permanent)).setItem(permanent ? key : `${key}:${environment.version}`, value);
  }

  async removeItem(key: string, permanent: boolean = false): Promise<void> {
    return await (await this.storageFor(permanent)).removeItem(permanent ? key : `${key}:${environment.version}`);
  }

  async clearAll(permanent: boolean = false): Promise<void> {
    return await (await this.storageFor(permanent)).clear();
  }

  async getAllKeys(permanent: boolean = false): Promise<string[]> {
    return await (await this.storageFor(permanent)).keys();
  }

  async removeOldVersions(): Promise<void> {
    const keys = await this.getAllKeys();
    const oldVersions = keys.filter((key) => !key.includes(environment.version));
    if (!oldVersions.length) return;

    oldVersions.forEach(async key => {
      await this.storage.removeItem(key);
    });
    console.log('Cleared old versions from indexeddb');
  }
}
