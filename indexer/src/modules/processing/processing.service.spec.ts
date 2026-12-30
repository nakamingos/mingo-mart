// The real modules pull in Supabase/config at import time; these tests only need their shapes.
jest.mock('@/modules/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('@/config/config.service', () => ({ AppConfigService: class {} }));
jest.mock('@/modules/shared/services/web3.service', () => ({ Web3Service: class {} }));
jest.mock('@/modules/shared/services/utility.service', () => ({ UtilityService: class {} }));
jest.mock('@/modules/shared/services/time.service', () => ({ TimeService: class {} }));
jest.mock('@/modules/comments/comments.service', () => ({ CommentsService: class {} }));
jest.mock('@/modules/marketplace/marketplace.service', () => ({ MarketplaceService: class {} }));
jest.mock('@/modules/points/points.service', () => ({ PointsService: class {} }));
jest.mock('@/modules/auctions/auctions.service', () => ({ AuctionsService: class {} }));
jest.mock('@/modules/external-venues/external-venues.service', () => ({ ExternalVenuesService: class {} }));

import { ConflictException, Logger } from '@nestjs/common';

import { EthscriptionsService } from '@/modules/ethscriptions/ethscriptions.service';
import { ProcessingService } from './processing.service';

const address = (n: number) => '0x' + n.toString(16).padStart(40, '0');
const hash = (n: number) => '0x' + n.toString(16).padStart(64, '0');

const [ALICE, BOB, CAROL] = [1, 2, 3].map(address);
const ITEM = hash(100);
const BLOCK = 50;

/** In-memory stand-in for the bits of StorageService that transfers use. */
class FakeStorage {
  owner = ALICE;
  prevOwner: string | null = null;
  events = new Map<string, any>();
  ownerUpdates = 0;
  failOwnerUpdates = 0;

  async checkEthscriptionExistsByHashId(hashId: string) {
    return hashId === ITEM ? { hashId, owner: this.owner, prevOwner: this.prevOwner } : null;
  }

  async addEvents(events: any[]) {
    for (const event of events) if (!this.events.has(event.txId)) this.events.set(event.txId, event);
  }

  async hasLaterEvent(hashId: string, txn: any, venues: string[]) {
    return [...this.events.values()].some((event) =>
      event.hashId === hashId && venues.includes(event.venue) && (
        event.blockNumber > Number(txn.blockNumber) ||
        (event.blockNumber === Number(txn.blockNumber) && event.txIndex > txn.transactionIndex)
      )
    );
  }

  async updateEthscriptionOwner(_hashId: string, prevOwner: string, newOwner: string) {
    if (this.failOwnerUpdates-- > 0) throw new Error('Owner update failed');
    this.ownerUpdates++;
    this.prevOwner = prevOwner;
    this.owner = newOwner;
  }

  async reconcileLegacyNativeEvents() {}

  async updateLastBlock() {}
}

type Txn = { transaction: any; receipt: any };

function transferTxn(n: number, from: string, to: string, blockNumber = BLOCK): Txn {
  const transaction = {
    hash: hash(n), from, to, input: ITEM, value: BigInt(0), transactionIndex: n,
    blockNumber: BigInt(blockNumber), blockHash: hash(blockNumber),
  };
  return { transaction, receipt: { status: 'success', logs: [], transactionIndex: n, transactionHash: hash(n) } };
}

function setup(blocks: Record<number, Txn[]>) {
  const storage = new FakeStorage();
  /** Runs after each transaction's transfers are processed, like the marketplace steps. */
  const laterStep = jest.fn(async (_txn: any, _receipt: any, _createdAt: Date): Promise<any[]> => []);

  const web3 = {
    getBlock: async ({ blockNumber }: { blockNumber: number }) => ({
      number: BigInt(blockNumber), hash: hash(blockNumber), parentHash: hash(blockNumber - 1),
      timestamp: BigInt(0), transactions: blocks[blockNumber],
    }),
  };
  const utility = { delay: async () => {}, possibleTransfer: () => true, possibleBatchTransfer: () => false };
  const none = async (): Promise<any[]> => [];

  const ethscriptions = new EthscriptionsService(
    null as any, null as any, null as any, storage as any, utility as any, {} as any, {} as any, {} as any,
  );
  const processing = new ProcessingService(
    web3 as any,
    storage as any,
    utility as any,
    { howLongAgo: () => '' } as any,
    ethscriptions,
    { processComments: none } as any,
    { processMarketplaceEvents: none } as any,
    { processMingoMartAuctionEvents: none } as any,
    { processExternalVenueEvents: laterStep } as any,
    { processPointsEvents: none } as any,
  );

  return { storage, processing, laterStep };
}

const transfersOf = (storage: FakeStorage) => [...storage.events.values()].map(({ from, to }) => [from, to]);

describe('ProcessingService', () => {
  beforeAll(() => Logger.overrideLogger(false));

  beforeEach(() => { jest.spyOn(console, 'log').mockImplementation(() => {}); });
  afterEach(() => { jest.restoreAllMocks(); });

  it('keeps every transfer, once, when a later step fails partway through a block', async () => {
    const { storage, processing, laterStep } = setup({
      [BLOCK]: [transferTxn(1, ALICE, BOB), transferTxn(2, BOB, CAROL), transferTxn(3, CAROL, ALICE)],
    });
    laterStep.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('Temporary failure'));

    await processing.processBlock(BLOCK);

    expect(transfersOf(storage)).toEqual([[ALICE, BOB], [BOB, CAROL], [CAROL, ALICE]]);
    expect(storage.owner).toBe(ALICE);
  });

  it('retries the whole block once, without also continuing the first try', async () => {
    const { processing, laterStep } = setup({
      [BLOCK]: [transferTxn(1, ALICE, BOB), transferTxn(2, BOB, CAROL), transferTxn(3, CAROL, ALICE)],
    });
    laterStep.mockRejectedValueOnce(new Error('Temporary failure'));

    await processing.processBlock(BLOCK);

    // The first try stops at transaction 1, then the retry processes all three
    expect(laterStep.mock.calls.map(([txn]) => txn.transactionIndex)).toEqual([1, 1, 2, 3]);
  });

  it('finishes a transfer whose owner update failed after its event was saved', async () => {
    const { storage, processing } = setup({ [BLOCK]: [transferTxn(1, ALICE, BOB)] });
    storage.failOwnerUpdates = 1;

    await processing.processBlock(BLOCK);

    expect(transfersOf(storage)).toEqual([[ALICE, BOB]]);
    expect(storage.owner).toBe(BOB);
  });

  it('waits for the checkpoint and retries it without reprocessing transactions', async () => {
    const { storage, processing, laterStep } = setup({ [BLOCK]: [transferTxn(1, ALICE, BOB)] });
    let finishCheckpoint: () => void;
    let reportRetry: () => void;
    const retryStarted = new Promise<void>(resolve => { reportRetry = resolve; });
    const checkpoint = jest.spyOn(storage, 'updateLastBlock')
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockImplementationOnce(() => new Promise<void>(resolve => {
        finishCheckpoint = resolve;
        reportRetry();
      }));
    const finished = jest.fn();
    const job = processing.processBlock(BLOCK).then(finished);

    await Promise.race([job, retryStarted]);
    expect(checkpoint).toHaveBeenCalledTimes(2);
    expect(finished).not.toHaveBeenCalled();
    finishCheckpoint();
    await job;
    expect(laterStep).toHaveBeenCalledTimes(1);
  });

  it("doesn't change anything when a block is processed again", async () => {
    const { storage, processing } = setup({ [BLOCK]: [transferTxn(1, ALICE, BOB), transferTxn(2, BOB, CAROL)] });

    await processing.processBlock(BLOCK);
    const before = [...storage.events.keys()];
    await processing.processBlock(BLOCK, false);

    expect([...storage.events.keys()]).toEqual(before);
    expect([storage.owner, storage.prevOwner]).toEqual([CAROL, BOB]);
    expect(storage.ownerUpdates).toBe(2);
  });

  it('returns unresolved ownership history to the replay caller before changing the owner', async () => {
    const { storage, processing } = setup({ [BLOCK]: [transferTxn(1, ALICE, BOB)] });
    const conflict = new ConflictException('Unresolved legacy ownership');
    jest.spyOn(storage, 'reconcileLegacyNativeEvents').mockRejectedValueOnce(conflict);
    const retry = jest.spyOn(processing, 'retryBlock');
    await expect(processing.processBlock(BLOCK, false)).rejects.toBe(conflict);
    expect(retry).not.toHaveBeenCalled();
    expect(storage.ownerUpdates).toBe(0);
  });

  it("doesn't replay an old transfer when its sender owns the item again", async () => {
    const { storage, processing } = setup({
      [BLOCK]: [transferTxn(1, ALICE, BOB)],
      [BLOCK + 1]: [transferTxn(2, BOB, ALICE, BLOCK + 1)],
    });

    await processing.processBlock(BLOCK);
    await processing.processBlock(BLOCK + 1);
    await processing.processBlock(BLOCK, false);

    expect([storage.owner, storage.prevOwner]).toEqual([ALICE, BOB]);
    expect(storage.events.size).toBe(2);
  });
});

it('keeps every paid batch transfer and preserves its payment through an owner-write retry', async () => {
  const second = hash(101);
  const owners = new Map([[ITEM, ALICE], [second, ALICE]]);
  const nativeEvents = new Map<string, { txId: string; value: string }>();
  const paid = jest.fn(async (event: { txId: string; value: string }) => {
    const prior = nativeEvents.get(event.txId);
    if (prior) return prior.value;
    const value = nativeEvents.size ? '0' : event.value;
    nativeEvents.set(event.txId, { ...event, value });
    return value;
  });
  const update = jest.fn(async (id: string, _previous: string, owner: string) => { owners.set(id, owner); });
  update.mockRejectedValueOnce(new Error('retry owner write'));
  const storage = {
    checkEthscriptionsExistsByHashIds: async () => [{ hashId: second }, { hashId: ITEM }],
    checkEthscriptionExistsByHashId: async (hashId: string) => ({ hashId, owner: owners.get(hashId) }),
    hasLaterEvent: async () => false,
    savePaidNativeBatchTransfer: paid,
    updateEthscriptionOwner: update,
  };
  const service = new EthscriptionsService(
    null, null, null, storage as any, { possibleBatchTransfer: () => true } as any, null, null, null,
  );
  const txn = { ...transferTxn(1, ALICE, BOB).transaction, input: ITEM + second.slice(2), value: 100n };
  await expect(service.processEsip5(txn as any, new Date(0))).rejects.toThrow('retry owner write');
  await service.processEsip5(txn as any, new Date(0));
  await service.processEsip5(txn as any, new Date(0));
  expect([...owners.values()]).toEqual([BOB, BOB]);
  expect([...nativeEvents.values()].map(e => e.value)).toEqual(['100', '0']);
  expect(paid).toHaveBeenCalledTimes(3);
});
