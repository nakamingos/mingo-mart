import { StorageService } from './storage.service';
import { EthscriptionsService } from '../ethscriptions/ethscriptions.service';
import { stringToHex } from 'viem';
import type { Transaction, TransactionReceipt } from 'viem';
import type { AppConfigService } from '@/config/config.service';
import { UtilityService } from '../shared/services/utility.service';

const hash = (digit: string) => ('0x' + digit.repeat(64)) as `0x${string}`;
const alice = '0x' + 'a'.repeat(40);
const bob = '0x' + 'b'.repeat(40);
const item = hash('1');
function transaction(txHash: string, index: number, from: string, to: string, input: string) {
  return { hash: txHash, transactionIndex: index, blockNumber: 50n, blockHash: hash('f'),
    from, to, input, value: 0n } as Transaction;
}
const creation = transaction(item, 0, alice, alice, stringToHex('data:text/plain,legacy'));
const outgoing = transaction(hash('2'), 1, alice, bob, item);
const incoming = transaction(hash('3'), 2, bob, alice, item);

function receipt(tx: Transaction) {
  return { status: 'success', transactionHash: tx.hash, transactionIndex: tx.transactionIndex,
    blockHash: tx.blockHash, blockNumber: tx.blockNumber, logs: [] } as unknown as TransactionReceipt;
}

function fixture(chainId = 1) {
  const db = new StorageService({ chain: { chainIdL1: chainId },
    supabase: { url: 'https://fixture.invalid', serviceRoleKey: 'fixture' } } as AppConfigService);
  const rows = [creation, outgoing, incoming].map(tx => ({
    txHash: tx.hash, hashId: item, type: tx === creation ? 'created' : 'transfer',
    from: tx.from, to: tx.to, value: '0', blockHash: tx.blockHash, blockNumber: 50, txIndex: tx.transactionIndex,
    txId: `${tx.hash}-${tx.transactionIndex}-0`, venue: null as string | null,
  }));
  const owner = { hashId: item, owner: alice, prevOwner: bob };
  jest.spyOn(db, 'checkEthscriptionExistsByHashId').mockResolvedValue(owner as any);
  jest.spyOn(db, 'checkEthscriptionExistsBySha').mockResolvedValue(true);
  jest.spyOn(db, 'checkIsCuratedCollection').mockResolvedValue({ slug: 'test' } as any);
  const changeOwner = jest.spyOn(db, 'updateEthscriptionOwner').mockImplementation(async (_id, from, to) => {
    owner.prevOwner = from;
    owner.owner = to;
  });
  const service = new EthscriptionsService(null, null, null, db, new UtilityService(), null, null, null);
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    expect(url.pathname).toBe('/rest/v1/events' + (chainId === 1 ? '' : '_sepolia'));
    const q = url.searchParams;
    if (init.method === 'PATCH') {
      const row = rows.find(r => 'eq.' + r.txId === q.get('txId') && r.venue === null);
      expect(q.get('venue')).toBe('is.null');
      Object.assign(row, JSON.parse(String(init.body)));
      return Response.json({ txId: row.txId });
    }
    if (init.method === 'POST') {
      for (const row of JSON.parse(String(init.body))) {
        if (!rows.some(r => r.txId === row.txId)) rows.push(row);
      }
      return new Response(null, { status: 201 });
    }
    if (q.has('or')) {
      expect(q.get('hashId')).toBe('eq.' + item);
      const [venue, position] = q.getAll('or');
      expect(venue).toContain('and(venue.is.null,type.in.(created,transfer))');
      expect(position).toContain('and(blockNumber.eq.50,txIndex.gt.1)');
      return Response.json(rows.filter(r => r.hashId === item && r.txIndex > outgoing.transactionIndex));
    }
    if (q.get('venue') === 'is.null') {
      const fields = q.get('select').split(',');
      const matches = rows.filter(r => 'eq.' + r.txHash === q.get('txHash') && !r.venue);
      return Response.json(matches.map(row => Object.fromEntries(fields.map(key => [key, row[key]]))));
    }
    return Response.json(rows.filter(r => q.get('txHash')?.includes(r.txHash)));
  });
  async function replay(tx: Transaction) {
    const events = await service.processEthscriptionsEvents(tx, receipt(tx), new Date(0));
    if (events?.length) await db.addEvents(events);
  }
  return { rows, owner, changeOwner, db, replay };
}

afterEach(() => jest.restoreAllMocks());

it.each([1, 11155111])('preserves creation and A to B to A across overlapping replay on %i', async chain => {
  const { rows, owner, changeOwner, replay } = fixture(chain);
  for (const tx of [creation, outgoing, creation, outgoing]) await replay(tx);
  expect(rows.map(r => r.type)).toEqual(['created', 'transfer', 'transfer']);
  expect(rows.map(r => r.venue)).toEqual(['native-ethscriptions', 'native-ethscriptions', null]);
  expect(rows[0].txId).toBe(`${item}-0-input-${item}`);
  expect(rows[1].txId).toBe(`${outgoing.hash}-1-input-${item}`);
  expect(owner).toMatchObject({ owner: alice, prevOwner: bob });
  expect(changeOwner).not.toHaveBeenCalled();
});

it.each(['block mismatch', 'multiple legacy rows', 'receipt logs', 'wrong receipt'])('holds ambiguous history for review (%s)', async reason => {
  const { rows, db } = fixture();
  const evidence = receipt(outgoing);
  if (reason === 'block mismatch') rows[1].blockHash = hash('e');
  if (reason === 'multiple legacy rows') rows.push({ ...rows[1], txId: outgoing.hash + '-1-1' });
  if (reason === 'receipt logs') evidence.logs.push({} as any);
  if (reason === 'wrong receipt') evidence.transactionHash = incoming.hash;
  await expect(db.reconcileLegacyNativeEvents(outgoing, evidence, false)).rejects.toThrow('needs reconciliation');
  expect(rows.every(row => row.venue === null)).toBe(true);
});

it('only accepts a saved native transfer at the requested chain position when given one', async () => {
  const { rows, db } = fixture();
  rows[1].venue = 'native-ethscriptions';
  const query = jest.mocked(globalThis.fetch).mockImplementation(async (input) => {
    const filters = new URL(String(input)).searchParams;
    return Response.json(rows.filter(row => Object.entries(row).every(([key, value]) =>
      !filters.has(key) || filters.get(key) === `eq.${value}`,
    )));
  });

  await expect(db.hasNativeTransfer(item, outgoing.hash, alice, bob, outgoing)).resolves.toBe(true);
  await expect(db.hasNativeTransfer(item, outgoing.hash, alice, bob, {
    ...outgoing, blockHash: hash('e'),
  })).resolves.toBe(false);
  await expect(db.hasNativeTransfer(item, outgoing.hash, alice, bob, {
    ...outgoing, transactionIndex: 2,
  })).resolves.toBe(false);
  await expect(db.hasNativeTransfer(item, outgoing.hash, alice, bob, {
    ...outgoing, blockHash: null,
  })).resolves.toBe(false);
  expect(query).toHaveBeenCalledTimes(3);
});
