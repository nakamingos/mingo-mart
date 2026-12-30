import { Inject, Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';

import { BlockProcessingQueue } from '@/modules/queue/queues/block-processing.queue';
import { BridgeProcessingQueue } from '@/modules/queue/queues/bridge-processing.queue';

import { CanonicalChainError, ProcessingService } from '@/modules/processing/processing.service';
import { serializeIndexedWrite } from '@/modules/processing/indexed-writes';
import { AppConfigService } from '@/config/config.service';
import { LOCAL_CHAIN_ID } from '@/config/configuration';

import { UtilityService } from '@/modules/shared/services/utility.service';
import { Web3Service } from '@/modules/shared/services/web3.service';
import { EvmService } from '@/modules/evm/evm.service';
@Injectable()
export class AppService implements OnModuleInit {

  constructor(
    @Inject('WEB3_SERVICE_L1') private readonly web3SvcL1: Web3Service,
    @Optional() private readonly blockQueue: BlockProcessingQueue,
    @Optional() private readonly bridgeQueue: BridgeProcessingQueue,
    private readonly processingSvc: ProcessingService,
    private readonly utilSvc: UtilityService,
    private readonly configSvc: AppConfigService,
    private readonly evmSvc: EvmService
  ) {}

  async onModuleInit() {
    if (this.configSvc.features.queue) {
      await this.blockQueue.pauseQueue();
      // Clear the queue
      await Promise.all([
        this.blockQueue.clearQueue(),
        this.bridgeQueue.clearQueue()
      ]);
      Logger.debug('Queue Cleared');

      // Start the indexer
      this.startIndexer().catch(console.error);
    }
  }

  /**
   * Backfill from the saved checkpoint, then poll from the next unqueued height.
   */
  async startIndexer(): Promise<void> {
    try {
      await this.utilSvc.delay(10000);
      await this.blockQueue.pauseQueue();

      const checkpoint = await serializeIndexedWrite(() => this.processingSvc.verifySavedCheckpoint(true));
      // Preserve the overlap on the first startup with a legacy, height-only checkpoint.
      let startBlock = checkpoint?.pendingBlockNumber ?? (checkpoint?.blockHash
        ? checkpoint.blockNumber + 1
        : checkpoint?.blockNumber ? Math.max(1, checkpoint.blockNumber - 10) : null);
      if (this.configSvc.chain.chainIdL1 === LOCAL_CHAIN_ID) startBlock = Math.max(1, startBlock ?? 1);
      const nextBlock = await this.startBackfill(startBlock);
      await this.blockQueue.resumeQueue();
      await this.startPolling(nextBlock);

    } catch (error) {
      if (error instanceof CanonicalChainError) return;
      Logger.error(error);
      this.startIndexer();
    }
  }

  /**
   * Starts the backfill process from a specified block number.
   *
   * @param startBlock - The first block to enqueue, or null to start at the current head.
   * @returns The next height to enqueue after backfill.
   * @throws An error if the start block is greater than the latest block.
   */
  async startBackfill(startBlock: number | null): Promise<number> {
    const latestBlock = await this.web3SvcL1.getBlock({});

    Logger.debug('Starting Backfill');

    const latestBlockNum = Number(latestBlock.number);
    startBlock ??= latestBlockNum;
    if (startBlock > latestBlockNum + 1) throw new Error('RPC Error: Start block is ahead of the chain');

    while (startBlock < latestBlockNum) {
      await this.addBlockToQueue(startBlock, new Date().getTime());
      startBlock++;
    }
    return startBlock;
  }

  /**
   * Polls the head and enqueues every height in order, including blocks mined during backfill.
   */
  async startPolling(nextBlock: number): Promise<void> {
    const client = this.evmSvc.publicClientL1;
    Logger.debug(`Polling L1 from block ${nextBlock}`);

    while (!this.processingSvc?.halted) {
      try {
        const head = Number(await client.getBlockNumber({ cacheTime: 0 }));
        while (nextBlock <= head && !this.processingSvc?.halted) {
          await this.addBlockToQueue(nextBlock, Date.now());
          nextBlock++;
        }
      } catch (error) {
        // Keep the cursor on the failed height so the next poll can resume there.
        Logger.error(`L1 polling failed at block ${nextBlock}`, error);
      }
      await this.utilSvc.delay(client.pollingInterval);
    }
  }

  /**
   * Adds a block to the processing queue.
   *
   * @param blockNum - The block number to add to the queue.
   * @param blockTimestamp - The timestamp of the block to add to the queue.
   * @returns A Promise that resolves when the block is added to the queue.
   */
  async addBlockToQueue(
    blockNum: number,
    blockTimestamp: number
  ): Promise<void> {
    await this.blockQueue.addBlockToQueue(blockNum, blockTimestamp);
  }
}
