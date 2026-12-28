import { type DecodeEventLogReturnType, decodeEventLog, encodeAbiParameters, encodeEventTopics, zeroAddress } from 'viem';
import { ExternalVenuesService } from './external-venues.service';
import { MEMESCRIBE_MARKET_ADDRESS_L1 as MARKET, memescribeMarketL1 } from './external-venues.constants';
import recordedLogs from './fixtures/memescribe-logs.json';

const HASH = `0x${'ab'.repeat(32)}`;
const SELLER = '0x00000000000000000000000000000000000000aa';
const BUYER = '0x00000000000000000000000000000000000000bb';
const OTHER = '0x00000000000000000000000000000000000000ff';
const transaction = { hash: `0x${'11'.repeat(32)}`, from: OTHER, blockHash: `0x${'22'.repeat(32)}`, blockNumber: 100n, transactionIndex: 3 } as any;
function log(eventName: string, logIndex = 1) {
  return { address: MARKET, logIndex,
    topics: encodeEventTopics({ abi: memescribeMarketL1, eventName: eventName as any, args: { ethscriptionId: HASH, potentialEthscriptionId: HASH, owner: SELLER, seller: SELLER, buyer: BUYER } as any }),
    data: ['EthscriptionListed', 'EthscriptionPurchased'].includes(eventName) ? encodeAbiParameters([{ type: 'uint256' }], [49n]) : '0x',
  } as any;
}
function setup({ historical = false, seller = SELLER, transfer = true, known = true } = {}) {
  const storage = {
    checkEthscriptionExistsByHashId: jest.fn(async () => known ? { hashId: HASH } : null),
    hasLaterEvent: jest.fn(async () => historical),
    getNativeOwnershipAt: jest.fn(async () => ({ to: MARKET, from: seller })),
    hasNativeTransfer: jest.fn(async () => transfer),
    applyMarketListingEvent: jest.fn(async () => true), removeListing: jest.fn(async () => {}),
  };
  const service = new ExternalVenuesService({ chain: { chainIdL1: 1 } } as any, storage as any);
  const run = (logs: any[], status = 'success') => (service as any).processMemeScribeMarketEvents(transaction, { logs, status }, new Date(0));
  return { storage, service, run };
}

describe('MemeScribe verified market events', () => {
  it('propagates a failed sale write and retries the same event identity', async () => {
    const { run, storage } = setup();
    const logs = [log('EthscriptionPurchased')];
    const write = storage.applyMarketListingEvent;
    write.mockRejectedValueOnce(new Error('event write failed'));
    await expect(run(logs)).rejects.toThrow('event write failed');
    const events = await run(logs);
    expect(events).toHaveLength(1);
    expect(write.mock.calls).toEqual([[events[0]], [events[0]]]);
    expect(events[0]).toMatchObject({ type: 'HashBought', value: '49' });
  });

  it('stores real offers with the depositor as seller, including smart-wallet callers', async () => {
    const { run, storage } = setup();
    expect(await run([log('EthscriptionListed')])).toEqual([expect.objectContaining({ type: 'HashOffered', venue: 'memescribe-market', from: SELLER, to: zeroAddress, value: '49' })]);
    expect(storage.applyMarketListingEvent).toHaveBeenCalledWith(expect.objectContaining({ hashId: HASH, venue: 'memescribe-market', from: SELLER, to: zeroAddress, value: '49' }));
    expect(storage.getNativeOwnershipAt).toHaveBeenCalledWith(HASH, transaction, true);
  });
  it('ignores fake depositor offers, clearing the overwritten on-chain offer', async () => {
    const { run, storage } = setup({ seller: OTHER });
    expect(await run([log('EthscriptionListed')])).toEqual([]);
    expect(storage.applyMarketListingEvent).not.toHaveBeenCalled();
    expect(storage.removeListing).toHaveBeenCalledWith(HASH, 'memescribe-market');
  });
  it.each(['EthscriptionListed', 'EthscriptionPurchased', 'EthscriptionDelisted'])('backfills %s without altering current listings', async (name) => {
    const { run, storage } = setup({ historical: true });
    expect(await run([log(name)])).toHaveLength(1);
    expect(storage.applyMarketListingEvent).not.toHaveBeenCalled();
    expect(storage.removeListing).not.toHaveBeenCalled();
  });
  it('records the emitted sale price only with an accepted protocol transfer', async () => {
    const { run, storage } = setup();
    expect(await run([log('EthscriptionPurchased')])).toEqual([expect.objectContaining({ type: 'HashBought', from: SELLER, to: BUYER, value: '49' })]);
    expect(storage.hasNativeTransfer).toHaveBeenCalledWith(HASH, transaction.hash, MARKET, BUYER);
    expect(storage.applyMarketListingEvent).toHaveBeenCalled();
    expect(await setup({ transfer: false }).run([log('EthscriptionPurchased')])).toEqual([]);
    expect(await setup({ seller: OTHER }).run([log('EthscriptionPurchased')])).toEqual([]);
  });
  it('records delistings even after their listing row is removed', async () => {
    const { run, storage } = setup();
    expect(await run([log('EthscriptionDelisted')])).toEqual([expect.objectContaining({ type: 'HashNoLongerForSale', from: SELLER, value: '0' })]);
    expect(storage.applyMarketListingEvent).toHaveBeenCalled();
  });
  it('clears withdrawn offers without duplicating native transfers', async () => {
    const { run, storage } = setup();
    expect(await run([log('PotentialEthscriptionWithdrawn')])).toEqual([]);
    expect(storage.removeListing).toHaveBeenCalledWith(HASH, 'memescribe-market');
    const fake = setup({ transfer: false });
    expect(await fake.run([log('PotentialEthscriptionWithdrawn')])).toEqual([]);
    expect(fake.storage.removeListing).not.toHaveBeenCalled();
  });
  it('ignores failed transactions, foreign emitters, unknown items, and unrelated logs', async () => {
    expect(await setup().run([log('EthscriptionPurchased')], 'failure')).toEqual([]);
    expect(await setup().run([{ ...log('EthscriptionListed'), address: OTHER }])).toEqual([]);
    expect(await setup({ known: false }).run([log('EthscriptionListed')])).toEqual([]);
    expect(await setup().run([{ ...log('EthscriptionListed'), topics: ['0x' + 'ff'.repeat(32)] }])).toEqual([]);
  });
  it('uses deterministic IDs and distinct positions for batch events', async () => {
    const { run } = setup();
    const logs = [log('EthscriptionPurchased', 5), log('EthscriptionPurchased', 3)];
    const first = await run(logs);
    expect(first).toEqual(await run(logs));
    expect(new Set(first.map(e => e.txId)).size).toBe(2);
    expect(first[0].txId).toContain('log-000003');
  });
  it('routes the logs through the public mainnet processor', async () => {
    const { service } = setup();
    const result = await service.processExternalVenueEvents(transaction, { logs: [log('EthscriptionListed')], status: 'success' } as any, new Date(0));
    expect(result).toEqual([expect.objectContaining({ venue: 'memescribe-market', type: 'HashOffered' })]);
  });
});

// Actual mainnet receipts, recorded by transaction hash in the fixture.
it.each(recordedLogs)('decodes mainnet $eventName with the verified ABI', async recorded => {
  const decoded: DecodeEventLogReturnType<typeof memescribeMarketL1> = decodeEventLog({ abi: memescribeMarketL1, data: recorded.data as `0x${string}`, topics: recorded.topics as [`0x${string}`, ...`0x${string}`[]] });
  if (decoded.eventName === 'PotentialEthscriptionWithdrawn') throw Error('Expected a market event');
  const { run } = setup({ seller: decoded.args.seller.toLowerCase() });
  const events = await run([recorded]);
  expect(events).toHaveLength(1);
  expect(events[0].hashId).toBe(decoded.args.ethscriptionId.toLowerCase());
  expect(events[0].type).toBe({ EthscriptionListed: 'HashOffered', EthscriptionDelisted: 'HashNoLongerForSale', EthscriptionPurchased: 'HashBought' }[decoded.eventName]);
  if (decoded.eventName !== 'EthscriptionDelisted') expect(events[0].value).toBe(decoded.args.price.toString());
});
