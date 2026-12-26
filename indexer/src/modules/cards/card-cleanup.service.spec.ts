import { CardCleanupService } from './card-cleanup.service';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const card = (n: number, suffix = '') => `details-${hash(n)}${suffix}.png`;

function setup(names: string[], sold: string[] = [], chainIdL1 = 1) {
  const storageSvc = {
    getCardImagesMadeBefore: jest.fn(async (_before: Date) => names),
    getNeverSold: jest.fn(async (hashIds: string[]) => hashIds.filter((hashId) => !sold.includes(hashId))),
    removeCardImages: jest.fn(async (removed: string[]) => removed.length),
  };
  const cleanup = new CardCleanupService({ chain: { chainIdL1 } } as any, storageSvc as any);
  return { cleanup, storageSvc };
}

describe('CardCleanupService', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('deletes only default cards of items that never sold', async () => {
    const { cleanup, storageSvc } = setup([
      card(1), card(1, '-x'), card(1, '-xchat'), card(2), card(2, '-x'),
      'collection-birds.png', 'collection-birds.gif', 'collection-birds-x.png', 'details-0x12.png', '.emptyFolderPlaceholder',
    ], [hash(2)]);

    expect(await cleanup.clean()).toBe(1);
    expect(storageSvc.removeCardImages.mock.calls).toEqual([[[card(1)]]]);
  });

  it('asks for cards made over a week ago', async () => {
    const { cleanup, storageSvc } = setup([]);
    await cleanup.clean();
    const before = storageSvc.getCardImagesMadeBefore.mock.calls[0][0];
    expect(Math.abs(Date.now() - before.getTime() - 7 * 24 * 60 * 60 * 1000)).toBeLessThan(5000);
    expect(storageSvc.removeCardImages).not.toHaveBeenCalled();
  });

  it('looks items up and deletes in batches', async () => {
    const { cleanup, storageSvc } = setup(Array.from({ length: 250 }, (_, n) => card(n + 1)));
    expect(await cleanup.clean()).toBe(250);
    expect(storageSvc.getNeverSold.mock.calls.map(([hashIds]) => hashIds.length)).toEqual([100, 100, 50]);
  });

  it('deletes nothing when the sales lookup fails', async () => {
    const { cleanup, storageSvc } = setup([card(1)]);
    storageSvc.getNeverSold.mockRejectedValue(new Error('offline'));
    expect(await cleanup.clean()).toBe(0);
    expect(storageSvc.removeCardImages).not.toHaveBeenCalled();
  });

  it('runs on mainnet only, daily, until the module stops', async () => {
    jest.useFakeTimers();
    const sepolia = setup([], [], 11155111);
    const mainnet = setup([]);
    sepolia.cleanup.onModuleInit();
    mainnet.cleanup.onModuleInit();
    await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(sepolia.storageSvc.getCardImagesMadeBefore).not.toHaveBeenCalled();
    expect(mainnet.storageSvc.getCardImagesMadeBefore).toHaveBeenCalledTimes(2);

    mainnet.cleanup.onModuleDestroy();
    await jest.advanceTimersByTimeAsync(48 * 60 * 60 * 1000);
    expect(mainnet.storageSvc.getCardImagesMadeBefore).toHaveBeenCalledTimes(2);
  });
});
