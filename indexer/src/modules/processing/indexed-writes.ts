let pending: Promise<unknown> = Promise.resolve();

/** Sequence live L1 processing and manual replays, including their checkpoint writes. */
export function serializeIndexedWrite<T>(write: () => Promise<T>): Promise<T> {
  const result = pending.then(write);
  pending = result.catch(() => undefined);
  return result;
}
