import { AsyncLocalStorage } from 'node:async_hooks';

const writeScope = new AsyncLocalStorage<() => Promise<void>>();

/** Scope the write fence to this block's Supabase calls, including calls from its handlers. */
export function trackBlockWrites<T>(beforeWrite: () => Promise<void>, process: () => Promise<T>): Promise<T> {
  let fence: Promise<void> | undefined;
  return writeScope.run(() => {
    fence ??= writeScope.exit(beforeWrite).catch(error => {
      fence = undefined;
      throw error;
    });
    return fence;
  }, process);
}

export async function fenceBlockWrite(): Promise<void> {
  await writeScope.getStore()?.();
}

export const trackedDatabaseFetch: typeof fetch = async (input, init) => {
  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') await fenceBlockWrite();
  return fetch(input, init);
};
