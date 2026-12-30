import { trackedDatabaseFetch, trackBlockWrites } from './block-writes';

afterEach(() => jest.restoreAllMocks());

it('fences concurrent mutations once before sending them while reads need no fence', async () => {
  const order: string[] = [];
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    order.push(init?.method ?? 'GET');
    return new Response(null, { status: 204 });
  });
  const endpoint = 'https://fixture.invalid';
  await trackBlockWrites(async () => {
    order.push('fence');
    await trackedDatabaseFetch(endpoint, { method: 'PATCH' });
  }, async () => {
    await trackedDatabaseFetch(endpoint);
    await Promise.all([
      trackedDatabaseFetch(endpoint, { method: 'POST' }),
      trackedDatabaseFetch(endpoint, { method: 'DELETE' }),
    ]);
  });
  expect(order).toEqual(['GET', 'fence', 'PATCH', 'POST', 'DELETE']);
});

it('blocks a mutation when saving the fence fails and retries it on the next attempt', async () => {
  const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }));
  const fence = jest.fn().mockRejectedValueOnce(new Error('Database unavailable')).mockResolvedValueOnce(undefined);
  const write = () => trackedDatabaseFetch('https://fixture.invalid', { method: 'POST' });
  await trackBlockWrites(fence, async () => {
    await expect(write()).rejects.toThrow('Database unavailable');
    expect(fetch).not.toHaveBeenCalled();
    await write();
  });
  expect(fence).toHaveBeenCalledTimes(2);
  expect(fetch).toHaveBeenCalledTimes(1);
});
