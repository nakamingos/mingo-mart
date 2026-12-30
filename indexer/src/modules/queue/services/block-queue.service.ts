import { Injectable, Logger } from '@nestjs/common';
import { OnQueueActive, OnQueueCompleted, OnQueueError, OnQueuePaused, OnQueueResumed, OnQueueWaiting, Process, Processor } from '@nestjs/bull';
import { Job } from 'bull';
import { setTimeout } from 'node:timers/promises';

import { BLOCK_PROCESSING_QUEUE } from '../constants/queue.constants';

import { ProcessingService } from '@/modules/processing/processing.service';
import { serializeIndexedWrite } from '@/modules/processing/indexed-writes';

@Injectable()
@Processor(BLOCK_PROCESSING_QUEUE)
export class BlockQueueService {

  constructor(
    private readonly processSvc: ProcessingService
  ) {}

  @Process({ name: 'BlockNumQueue', concurrency: 1 })
  async handleBlockNumberQueue(job: Job<any>) {
    const { blockNum } = job.data;
    await serializeIndexedWrite(async () => {
      while (true) {
        try {
          await this.processSvc.processBlock(blockNum);
          return;
        } catch (error) {
          Logger.error(`Failed to process L1 block ${blockNum}`, error);
          await setTimeout(5000);
        }
      }
    });
  }

  @OnQueueCompleted({ name: 'BlockNumQueue' })
  async onCompleted(job: Job<any>) {
    // Logger.debug(`Completed job ${job.id}`);
  }

  @OnQueueError({ name: 'BlockNumQueue' })
  async onBlockError(error: Error) {
    // Logger.error(`Error ${error}`);
  }

  @OnQueueActive({ name: 'BlockNumQueue' })
  async onBlockActive(job: Job<any>) {
    // When a job is proccessing
    // Logger.debug(`Active job ${job.id}`);
  }

  @OnQueuePaused()
  async onPaused() {
    Logger.warn('Queue paused');
  }

  @OnQueueResumed()
  async onResumed() {
    Logger.warn('Queue resumed');
  }

  @OnQueueWaiting()
  async onWaiting(jobId: number | string) {
    // Logger.debug(`Waiting job ${jobId}`);
  }
}
