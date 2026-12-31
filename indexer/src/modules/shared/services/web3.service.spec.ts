jest.mock('@/config/config.service', () => ({ AppConfigService: class {} }));
jest.mock('@/modules/evm/evm.service', () => ({ EvmService: class {} }));

import type { AppConfigService } from '@/config/config.service';
import type { EvmService } from '@/modules/evm/evm.service';
import { Web3Service } from './web3.service';

const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const blockHash = hash(100);
const otherBlockHash = hash(101);
const blockNumber = 50n;
const transactions = [1, 2].map((n, transactionIndex) => ({
  hash: hash(n), blockHash, blockNumber, transactionIndex,
}));
const block = { hash: blockHash, number: blockNumber, transactions };
const receipts = transactions.map((transaction) => ({
  blockHash,
  blockNumber: '0x32',
  transactionHash: transaction.hash,
  transactionIndex: `0x${transaction.transactionIndex}`,
  cumulativeGasUsed: '0x5208',
  gasUsed: '0x5208',
  logs: [],
  status: '0x1',
}));

function rpc() {
  return {
    getBlock: jest.fn().mockResolvedValue(block),
    request: jest.fn().mockResolvedValue(receipts),
  };
}

function fixture() {
  const primary = rpc();
  const backup = rpc();
  const evm = { publicClientL1: primary, publicClientL1Backup: backup, publicClientL2: primary };
  const service = new Web3Service(evm as unknown as EvmService, {} as AppConfigService).forLayer('L1');
  const read = () => service.getBlock({ blockNumber: Number(blockNumber), includeTransactions: true });
  return { primary, backup, service, read };
}

describe('reading blocks with receipts', () => {
  it('pairs receipts in transaction order without calling the backup for a coherent block', async () => {
    const { primary, backup, read } = fixture();
    primary.request.mockResolvedValue([...receipts].reverse());
    const result = await read();
    expect(result.transactions.map(({ receipt }) => receipt.transactionHash)).toEqual(transactions.map(tx => tx.hash));
    expect(primary.request).toHaveBeenCalledWith({ method: 'eth_getBlockReceipts', params: ['0x32'] });
    expect(backup.getBlock).not.toHaveBeenCalled();
  });

  it.each([
    ['null receipts', null],
    ['empty receipts', []],
    ['partial receipts', [receipts[0]]],
    ['duplicate receipts', [receipts[0], receipts[0]]],
    ['a mismatched block hash', [receipts[0], { ...receipts[1], blockHash: otherBlockHash }]],
    ['a mismatched block height', [receipts[0], { ...receipts[1], blockNumber: '0x33' }]],
    ['a mismatched transaction index', [receipts[0], { ...receipts[1], transactionIndex: '0x0' }]],
  ])('reads the whole block from the backup after %s', async (_label, invalidReceipts) => {
    const { primary, backup, read } = fixture();
    primary.request.mockResolvedValue(invalidReceipts);
    const result = await read();
    expect(result.transactions).toHaveLength(2);
    expect(backup.getBlock).toHaveBeenCalledWith({ blockNumber, includeTransactions: true });
    expect(backup.request).toHaveBeenCalledTimes(1);
  });

  it('uses the backup when the receipt request throws', async () => {
    const { primary, backup, read } = fixture();
    primary.request.mockRejectedValue(new Error('Pruned history'));
    await expect(read()).resolves.toMatchObject({ hash: blockHash });
    expect(backup.request).toHaveBeenCalledTimes(1);
  });

  it('uses a complete backup block when the primary block request throws', async () => {
    const { primary, backup, read } = fixture();
    primary.getBlock.mockRejectedValue(new Error('RPC unavailable'));
    await expect(read()).resolves.toMatchObject({ hash: blockHash });
    expect(backup.getBlock).toHaveBeenCalledTimes(1);
  });

  it('rejects a competing backup block, even if it could have valid receipts', async () => {
    const { primary, backup, read } = fixture();
    primary.request.mockResolvedValue([]);
    backup.getBlock.mockResolvedValue({ ...block, hash: otherBlockHash });
    await expect(read()).rejects.toThrow('Could not read a complete L1 block 50');
    expect(backup.request).not.toHaveBeenCalled();
  });

  it('rejects a block when both providers fail to supply receipts', async () => {
    const { primary, backup, read } = fixture();
    primary.request.mockRejectedValue(new Error('private provider details'));
    backup.request.mockResolvedValue(null);
    await expect(read()).rejects.toThrow(/^Could not read a complete L1 block 50 from the configured RPCs$/);
  });

  it('pins a latest-block retry to the height and hash already read', async () => {
    const { primary, backup, service } = fixture();
    primary.request.mockResolvedValue(null);
    await expect(service.getBlock({ includeTransactions: true })).resolves.toMatchObject({ hash: blockHash });
    expect(backup.getBlock).toHaveBeenCalledWith({ blockNumber, includeTransactions: true });
  });

  it('accepts a genuinely empty block and leaves header-only reads unchanged', async () => {
    const { primary, backup, service, read } = fixture();
    const emptyBlock = { ...block, transactions: [] };
    primary.getBlock.mockResolvedValue(emptyBlock);
    await expect(read()).resolves.toEqual(emptyBlock);
    await expect(service.getBlock({ blockNumber: Number(blockNumber) })).resolves.toEqual(emptyBlock);
    expect(primary.request).not.toHaveBeenCalled();
    expect(backup.getBlock).not.toHaveBeenCalled();
  });
});
