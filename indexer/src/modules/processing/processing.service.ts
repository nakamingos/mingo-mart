import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

import { Web3Service } from '@/modules/shared/services/web3.service';
import { StorageService, type BlockCheckpoint } from '@/modules/storage/storage.service';
import { trackBlockWrites } from '@/modules/storage/block-writes';

import { UtilityService } from '@/modules/shared/services/utility.service';
import { TimeService } from '@/modules/shared/services/time.service';
import { EthscriptionsService } from '@/modules/ethscriptions/ethscriptions.service';
import { CommentsService } from '@/modules/comments/comments.service';
import { MarketplaceService } from '@/modules/marketplace/marketplace.service';
import { PointsService } from '@/modules/points/points.service';
import { AuctionsService } from '@/modules/auctions/auctions.service';
import { ExternalVenuesService } from '@/modules/external-venues/external-venues.service';

import { Event } from '@/modules/storage/models/db';

import { FormattedTransaction, Transaction, TransactionReceipt } from 'viem';

export class CanonicalChainError extends ServiceUnavailableException {}
class BlockChangedDuringRetry extends Error {}

@Injectable()
export class ProcessingService {

  private haltReason: CanonicalChainError | null = null;
  private startedPendingHash: string | null = null;

  get halted(): boolean {
    return this.haltReason !== null;
  }

  constructor(
    @Inject('WEB3_SERVICE_L1') private readonly web3SvcL1: Web3Service,
    private readonly storageSvc: StorageService,
    private readonly utilSvc: UtilityService,
    private readonly timeSvc: TimeService,
    private readonly ethsSvc: EthscriptionsService,
    private readonly commentsSvc: CommentsService,
    private readonly marketplaceSvc: MarketplaceService,
    private readonly auctionsSvc: AuctionsService,
    private readonly externalVenuesSvc: ExternalVenuesService,
    private readonly pointsSvc: PointsService
  ) {}

  assertIndexingActive(): void {
    if (this.haltReason) throw this.haltReason;
  }

  private async verifyBlockHash(blockNumber: number, expected: string): Promise<void> {
    const canonical = await this.web3SvcL1.getBlock({ blockNumber });
    if (canonical.hash !== expected) throw new CanonicalChainError(`Replay block ${blockNumber} was replaced`);
  }

  private requireHash(blockNumber: number, expected: string, actual: string): void {
    if (actual === expected) return;
    this.haltReason = new CanonicalChainError(
      `L1 indexing halted at block ${blockNumber}: saved hash ${expected}, canonical hash ${actual}. Reconcile before restarting.`,
    );
    Logger.error(this.haltReason.message, ProcessingService.name);
    throw this.haltReason;
  }

  private async recoverMismatch(checkpoint: BlockCheckpoint, height: number, expected: string, allowRecovery: boolean): Promise<void> {
    const replacement = await this.web3SvcL1.getBlock({ blockNumber: height });
    if (replacement.hash === expected) throw new Error(`RPC changed branches while checking block ${height}; retrying`);
    if (!allowRecovery) throw new CanonicalChainError(`L1 checkpoint at block ${height} is awaiting reorg recovery`);

    if (height > (checkpoint.manualReplayThrough ?? 0)) {
      if (height === checkpoint.pendingBlockNumber && checkpoint.pendingCleanBlockHash === expected
          && this.startedPendingHash === expected
          && checkpoint.blockHash && height === checkpoint.blockNumber + 1
          && replacement.parentHash === checkpoint.blockHash) {
        await this.storageSvc.recoverCleanBlock(checkpoint);
        this.startedPendingHash = null;
        Logger.warn(`Discarded unwritten L1 block ${height}; resuming on ${replacement.hash}`, ProcessingService.name);
        return;
      }
      if (height === checkpoint.blockNumber && checkpoint.pendingBlockNumber === null
          && checkpoint.cleanBlockHash === expected && checkpoint.cleanBlockParentHash === replacement.parentHash) {
        const parent = await this.web3SvcL1.getBlock({ blockNumber: height - 1 });
        if (parent.hash === replacement.parentHash) {
          await this.storageSvc.recoverCleanBlock(checkpoint, {
            hash: parent.hash,
            createdAt: new Date(Number(parent.timestamp) * 1000),
          });
          Logger.warn(`Rewound clean L1 block ${height} from ${expected} to parent ${parent.hash}; resuming on ${replacement.hash}`, ProcessingService.name);
          return;
        }
      }
    }
    this.requireHash(height, expected, replacement.hash);
  }

  private async recoverPendingBlock(height: number, hash: string): Promise<void> {
    const checkpoint = await this.storageSvc.getBlockCheckpoint();
    if (checkpoint?.pendingBlockHash !== hash) throw new Error(`Pending L1 block ${height} changed`);
    await this.recoverMismatch(checkpoint, height, hash, true);
    return this.processBlock(height);
  }

  /** Validate durable state even if there is no new block to process after restart. */
  async verifySavedCheckpoint(allowRecovery = false): Promise<BlockCheckpoint | null> {
    this.assertIndexingActive();
    const checkpoint = await this.storageSvc.getBlockCheckpoint();
    if (!checkpoint) return null;
    const identities = [
      { height: checkpoint.blockNumber, hash: checkpoint.blockHash },
      { height: checkpoint.pendingBlockNumber, hash: checkpoint.pendingBlockHash },
    ];
    for (const { height, hash } of identities) {
      if (height === null || !hash) continue;
      const canonical = await this.web3SvcL1.getBlock({ blockNumber: height });
      if (canonical.hash !== hash) {
        await this.recoverMismatch(checkpoint, height, hash, allowRecovery);
        return this.verifySavedCheckpoint(allowRecovery);
      }
    }
    return checkpoint;
  }

  /**
   * Processes a block by retrieving its transactions, processing them, and adding the events to the database.
   * Optionally, updates the last block in the database.
   *
   * @param blockNum - The number of the block to process.
   * @param updateBlockDb - Whether to update the last block in the database. Default is true.
   * @returns A Promise that resolves when the block processing is complete.
   */
  async processBlock(n: number, updateBlockDb = true): Promise<void> {
    this.assertIndexingActive();

    const block = await this.web3SvcL1.getBlock({ blockNumber: n, includeTransactions: true });
    const { number, hash, parentHash, timestamp, transactions } = block;

    if (n !== Number(number)) throw new Error(`Block number mismatch: ${n} !== ${number}`);

    const blockNumber = Number(number);
    const createdAt = new Date(Number(timestamp) * 1000);
    let clean = false;

    if (updateBlockDb) {
      const checkpoint = await this.storageSvc.getBlockCheckpoint();
      if (checkpoint?.blockHash) {
        if (n < checkpoint.blockNumber) return;
        if (n === checkpoint.blockNumber) {
          if (checkpoint.blockHash === hash) return;
          await this.recoverMismatch(checkpoint, n, checkpoint.blockHash, true);
          return this.processBlock(n);
        }
        const next = checkpoint.blockNumber + 1;
        if (n === next + 1 && checkpoint.replayRequiredBlock === next) {
          await this.processBlock(next);
          return this.processBlock(n);
        }
        if (n !== next) {
          throw new Error(`L1 checkpoint is ${checkpoint.blockNumber}; cannot process block ${n} out of order`);
        }
        if (checkpoint.blockHash !== parentHash) {
          await this.recoverMismatch(checkpoint, checkpoint.blockNumber, checkpoint.blockHash, true);
          return this.processBlock(n);
        }
      }
      if (checkpoint?.pendingBlockHash) {
        if (checkpoint.pendingBlockNumber !== n) {
          throw new Error(`L1 block ${checkpoint.pendingBlockNumber} is pending; cannot process block ${n}`);
        }
        if (checkpoint.pendingBlockHash !== hash) {
          await this.recoverMismatch(checkpoint, n, checkpoint.pendingBlockHash, true);
          return this.processBlock(n);
        }
        clean = checkpoint.pendingCleanBlockHash === hash && this.startedPendingHash === hash;
      } else {
        await this.storageSvc.markBlockPending(n, hash);
        this.startedPendingHash = hash;
        clean = true;
      }
    } else {
      const checkpoint = await this.verifySavedCheckpoint();
      await this.verifyBlockHash(n, hash);
      await this.storageSvc.recordManualReplay(checkpoint, n);
    }

    // Log the block
    const timeAgo = this.timeSvc.howLongAgo(createdAt as any);
    Logger.log(
      `Processing block ${blockNumber} (L1)`,
      `${timeAgo.trim()}`
    );

    // Process the transactions & save their events
    const process = async () => {
      try {
        await this.processTransactions(transactions, createdAt);
      } catch (error) {
        console.log(error);
        if (!updateBlockDb) throw error;
        await this.retryBlock(blockNumber, hash);
      }
    };
    try {
      if (updateBlockDb) {
        await trackBlockWrites(async () => {
          await this.storageSvc.markPendingBlockWrite(n, hash);
          clean = false;
        }, process);
      } else {
        await process();
      }
    } catch (error) {
      if (error instanceof BlockChangedDuringRetry) return this.recoverPendingBlock(n, hash);
      throw error;
    }

    // Update the block in db
    if (updateBlockDb) {
      // Keep the queue on this block until its checkpoint is durable.
      while (true) {
        const canonical = await this.web3SvcL1.getBlock({ blockNumber });
        if (canonical.hash !== hash) {
          return this.recoverPendingBlock(n, hash);
        }
        try {
          await this.storageSvc.updateLastBlock(blockNumber, createdAt, hash, clean ? parentHash : null);
          this.startedPendingHash = null;
          break;
        } catch (error) {
          Logger.error(`Failed to checkpoint L1 block ${blockNumber}`, error);
          await this.utilSvc.delay(5000);
        }
      }
    }

  }

  /**
   * Retries processing a block if an error occurs.
   * @param blockNumber - The block number to retry.
   * @returns A Promise that resolves when the block processing is complete.
   */
  async retryBlock(blockNumber: number, expectedHash: string): Promise<void> {
    while (true) {
      await this.utilSvc.delay(5000);
      try {
        const { hash, timestamp, transactions } = await this.web3SvcL1.getBlock({ blockNumber, includeTransactions: true });
        if (hash !== expectedHash) throw new BlockChangedDuringRetry();
        await this.processTransactions(transactions, new Date(Number(timestamp) * 1000));
        return;
      } catch (error) {
        if (error instanceof BlockChangedDuringRetry) throw error;
        console.log(error);
      }
    }
  }

  /**
   * Processes an array of transactions and their receipts, in order, saving each transaction's
   * events before moving on to the next. Stops at the first error, so the caller can retry the
   * block. Anything already saved is skipped when it's processed again.
   * @param txns - An array of transactions and their receipts.
   * @param createdAt - The date when the transactions were created.
   */
  async processTransactions(
    txns: { transaction: FormattedTransaction; receipt: TransactionReceipt; }[],
    createdAt: Date
  ): Promise<void> {

    txns = txns.filter((txn) => txn.transaction.input !== '0x');

    // Sort by transaction index
    txns = txns.sort((a, b) => a.receipt.transactionIndex - b.receipt.transactionIndex);

    for (let i = 0; i < txns.length; i++) {
      const transaction = txns[i].transaction as Transaction;
      const receipt = txns[i].receipt as TransactionReceipt;

      const events = await this.processTransaction(transaction, receipt, createdAt);
      if (events.length) await this.storageSvc.addEvents(events);
    }
  }

  /**
   * Processes a transaction and returns an array of events.
   *
   * @param transaction - The transaction object to process.
   * @param receipt - The transaction receipt object.
   * @param createdAt - The date when the transaction was created.
   * @returns A promise that resolves to an array of events.
   */
  async processTransaction(
    transaction: Transaction,
    receipt: TransactionReceipt,
    createdAt: Date
  ): Promise<Event[]> {

    // Skip any transaction that failed
    if (receipt.status !== 'success') return [];

    const events: Event[] = [];

    // Process ethscriptions
    const ethscriptionsEvents = await this.ethsSvc.processEthscriptionsEvents(
      transaction,
      receipt,
      createdAt
    );
    if (ethscriptionsEvents?.length) events.push(...ethscriptionsEvents);

    // Process marketplace events
    const marketplaceEvents = await this.marketplaceSvc.processMarketplaceEvents(
      transaction,
      receipt,
      createdAt
    );
    if (marketplaceEvents?.length) events.push(...marketplaceEvents);

    // Process auction events
    const auctionEvents = await this.auctionsSvc.processMingoMartAuctionEvents(
      transaction,
      receipt,
      createdAt
    );
    if (auctionEvents?.length) events.push(...auctionEvents);

    // Process direct external ethscription venue events
    const externalVenueEvents = await this.externalVenuesSvc.processExternalVenueEvents(
      transaction,
      receipt,
      createdAt
    );
    if (externalVenueEvents?.length) events.push(...externalVenueEvents);

    // Process points events
    await this.pointsSvc.processPointsEvents(receipt);

    // Process comments
    await this.commentsSvc.processComments(
      transaction,
      createdAt
    );

    // const bridgeMainnetLogs = receipt.logs.filter(
    //   (log: any) => log.address.toLowerCase() === bridgeAddressL1.toLowerCase()
    // );
    // if (bridgeMainnetLogs.length) {
    //   Logger.debug(
    //     `Processing Points event (${chain})`,
    //     transaction.hash
    //   );
    //   await this.processBridgeMainnetEvents(bridgeMainnetLogs);
    //   return events;
    // }

    // Process nft events
    // const nftEvents = await this.nftSvc.processNftEvents(
    //   transaction,
    //   receipt,
    //   createdAt
    // );
    // if (nftEvents?.length) events.push(...nftEvents);

    return events;
  }

  /**
   * Processes a single transaction.
   * @param hash - The hash of the transaction to process.
   */
  async processSingleTransaction(hash: `0x${string}`) {
    const checkpoint = await this.verifySavedCheckpoint();
    const txn = await this.web3SvcL1.getTransaction(hash);
    const receipt = await this.web3SvcL1.getTransactionReceipt(hash);

    const block = await this.web3SvcL1.getBlock({ blockNumber: Number(txn.blockNumber) });
    if (block.hash !== txn.blockHash || block.hash !== receipt.blockHash) {
      throw new ServiceUnavailableException('Replay transaction and receipt are not on the same canonical block');
    }
    await this.storageSvc.recordManualReplay(checkpoint, Number(txn.blockNumber));
    const createdAt = new Date(Number(block.timestamp) * 1000);

    await this.processTransactions([{ transaction: txn, receipt }], createdAt);
  }

  async fenceManualVaultSync(): Promise<void> {
    const checkpoint = await this.verifySavedCheckpoint();
    const head = await this.web3SvcL1.getBlock({});
    await this.storageSvc.recordManualReplay(checkpoint, Number(head.number));
  }

}
