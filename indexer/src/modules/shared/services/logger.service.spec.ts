import { ConsoleLogger } from '@nestjs/common';
import { CustomLogger } from './logger.service';

describe('public indexer activity', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps diagnostic text and context out of live events and reconnect history', () => {
    for (const level of ['log', 'debug', 'warn', 'error'] as const) {
      jest.spyOn(ConsoleLogger.prototype, level).mockImplementation(() => {});
    }
    const logger = new CustomLogger();
    const marker = 'synthetic-provider-key';
    const diagnostic = 'RPC failed at https://example.invalid/' + marker;
    const live: unknown[] = [];
    const history: unknown[] = [];
    logger.singleLog$.subscribe(row => live.push(row));
    logger.logCollection$.subscribe(rows => history.push(rows));
    logger.error(diagnostic, { marker });
    logger.warn(new Error(diagnostic));
    logger.log({ message: diagnostic });
    logger.debug('Starting Backfill', { marker });
    logger.log('Processing block 123 (L1)', diagnostic);
    logger.log('Processing block 124 (L1)' + diagnostic);
    expect(ConsoleLogger.prototype.error).toHaveBeenCalledWith(diagnostic, { marker });
    expect(logger.getLogs().map(row => row.message)).toEqual(['Starting Backfill', 'Processing block 123 (L1)']);
    expect(JSON.stringify([live, history, logger.getLogs()])).not.toContain(marker);
  });
});
