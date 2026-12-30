jest.mock('@/modules/queue/queues/block-processing.queue', () => ({ BlockProcessingQueue: class {} }));
jest.mock('@/modules/queue/queues/bridge-processing.queue', () => ({ BridgeProcessingQueue: class {} }));
jest.mock('@/modules/storage/storage.service', () => ({ StorageService: class {} }));
jest.mock('@/config/config.service', () => ({ AppConfigService: class {} }));
jest.mock('@/modules/shared/services/web3.service', () => ({ Web3Service: class {} }));
jest.mock('@/modules/evm/evm.service', () => ({ EvmService: class {} }));

import { Logger } from '@nestjs/common';

import { AppService } from './app.service';

describe('L1 block queue handoff', () => {
  beforeAll(() => Logger.overrideLogger(false));

  it('enqueues every height when the head advances during backfill and a queue write fails', async () => {
    const enqueued: number[] = [];
    let failOnce = true;
    const queue = {
      addBlockToQueue: async (height: number) => {
        if (height === 101 && failOnce) {
          failOnce = false;
          throw new Error('Redis unavailable');
        }
        enqueued.push(height);
      },
    };
    const stop = new Error('End test polling');
    const delay = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(stop);
    const getBlockNumber = jest.fn().mockResolvedValueOnce(102n).mockResolvedValueOnce(104n);
    const indexer = new AppService(
      { getBlock: async () => ({ number: 100n }) } as any,
      queue as any,
      null,
      null,
      { delay } as any,
      null,
      { publicClientL1: { getBlockNumber, pollingInterval: 4000 } } as any,
    );

    const nextBlock = await indexer.startBackfill(98);
    expect(enqueued).toEqual([98, 99]);

    await expect(indexer.startPolling(nextBlock)).rejects.toBe(stop);
    expect(enqueued).toEqual([98, 99, 100, 101, 102, 103, 104]);
  });
});
