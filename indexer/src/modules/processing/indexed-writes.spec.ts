import { serializeIndexedWrite } from './indexed-writes';

it('runs a replay after live indexing and continues after a rejected replay', async () => {
  const order: string[] = [];
  let finishLive: () => void;
  const checkpoint = new Promise<void>(resolve => { finishLive = resolve; });
  const live = serializeIndexedWrite(async () => {
    order.push('live started');
    await checkpoint;
    order.push('live checkpoint saved');
  });
  const replay = serializeIndexedWrite(async () => {
    order.push('replay started');
    throw new Error('Retry this replay');
  });
  const next = serializeIndexedWrite(async () => { order.push('next live block'); });

  await Promise.resolve();
  expect(order).toEqual(['live started']);
  finishLive();
  await expect(replay).rejects.toThrow('Retry this replay');
  await Promise.all([live, next]);
  expect(order).toEqual(['live started', 'live checkpoint saved', 'replay started', 'next live block']);
});
