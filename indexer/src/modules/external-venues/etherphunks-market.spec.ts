import { encodeAbiParameters, encodeEventTopics, zeroAddress } from 'viem';

import { ExternalVenuesService } from './external-venues.service';
import { ETHERPHUNKS_MARKET_ADDRESS_L1, etherPhunksMarketL1 } from './external-venues.constants';

const HASH = '0x' + 'ab'.repeat(32);
const SELLER = '0x00000000000000000000000000000000000000aa';
const FAKE = '0x00000000000000000000000000000000000000ff';
const BUYER = '0x00000000000000000000000000000000000000bb';

const transaction = {
  hash: '0x' + '11'.repeat(32), from: SELLER, blockHash: '0x' + '22'.repeat(32), blockNumber: BigInt(100), transactionIndex: 3,
} as any;

/** A log of EtherPhunks' market, as the receipt has it */
function log(eventName: string, args: Record<string, unknown>, data: [string, unknown][] = [], logIndex = 0) {
  const topics = encodeEventTopics({ abi: etherPhunksMarketL1, eventName: eventName as any, args: args as any });
  return {
    address: ETHERPHUNKS_MARKET_ADDRESS_L1,
    topics,
    data: data.length ? encodeAbiParameters(data.map(([type]) => ({ type })), data.map(([, value]) => value)) : '0x',
    logIndex,
  };
}

function setup(listing: { listedBy: string } | null, prevOwner = SELLER) {
  const storageSvc = {
    checkEthscriptionExistsByHashId: jest.fn(async () => ({ owner: ETHERPHUNKS_MARKET_ADDRESS_L1, prevOwner })),
    hasLaterEvent: jest.fn(async () => false),
    getListing: jest.fn(async () => listing),
    addEvents: jest.fn(async () => {}),
    removeListing: jest.fn(async () => {}),
    applyMarketListingEvent: jest.fn(async () => true),
  };
  const svc = new ExternalVenuesService({ chain: { chainIdL1: 1 } } as any, storageSvc as any);
  const run = (logs: any[]) => (svc as any).processEtherPhunksMarketEvents(transaction, { logs }, new Date(0));
  return { storageSvc, run };
}

describe("EtherPhunks market (V2_2 per-seller listings)", () => {
  it('propagates a failed sale write and retries the same event identity', async () => {
    const { run, storageSvc } = setup({ listedBy: SELLER });
    const logs = [log('PhunkBought', { phunkId: HASH, fromAddress: SELLER, toAddress: BUYER }, [['uint256', 49n]])];
    const write = storageSvc.applyMarketListingEvent;
    write.mockRejectedValueOnce(new Error('event write failed'));
    await expect(run(logs)).rejects.toThrow('event write failed');
    const events = await run(logs);
    expect(events).toHaveLength(1);
    expect(write.mock.calls).toEqual([[events[0]], [events[0]]]);
    expect(events[0]).toMatchObject({ type: 'HashBought', value: '49' });
  });

  it('stores a listing by the escrowing owner', async () => {
    const { storageSvc, run } = setup(null);
    const events = await run([log('PhunkOfferedByOwner', { seller: SELLER, phunkId: HASH, toAddress: zeroAddress }, [['uint256', BigInt(49)]])]);

    expect(storageSvc.applyMarketListingEvent).toHaveBeenCalledWith(expect.objectContaining({ hashId: HASH, venue: 'etherphunks-market', from: SELLER, to: zeroAddress, value: '49' }));
    expect(events).toEqual([expect.objectContaining({ type: 'HashOffered', from: SELLER, value: '49' })]);
  });

  it("ignores a listing by someone who didn't deposit the item, keeping the real one", async () => {
    const { storageSvc, run } = setup({ listedBy: SELLER });
    const events = await run([log('PhunkOfferedByOwner', { seller: FAKE, phunkId: HASH, toAddress: zeroAddress }, [['uint256', BigInt(1)]])]);

    expect(storageSvc.applyMarketListingEvent).not.toHaveBeenCalled();
    expect(storageSvc.removeListing).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it("ends only the delisting seller's listing", async () => {
    const real = setup({ listedBy: SELLER });
    const events = await real.run([log('PhunkNoLongerForSaleByOwner', { seller: SELLER, phunkId: HASH })]);
    expect(real.storageSvc.applyMarketListingEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'HashNoLongerForSale' }));
    expect(events).toEqual([expect.objectContaining({ type: 'HashNoLongerForSale', from: SELLER })]);

    const fake = setup({ listedBy: SELLER });
    expect(await fake.run([log('PhunkNoLongerForSaleByOwner', { seller: FAKE, phunkId: HASH })])).toEqual([]);
    expect(fake.storageSvc.removeListing).not.toHaveBeenCalled();
  });

  it("records a sale only from the stored listing's seller", async () => {
    const real = setup({ listedBy: SELLER });
    const events = await real.run([log('PhunkBought', { phunkId: HASH, fromAddress: SELLER, toAddress: BUYER }, [['uint256', BigInt(49)]])]);
    expect(events).toEqual([expect.objectContaining({ type: 'HashBought', from: SELLER, to: BUYER, value: '49' })]);
    expect(real.storageSvc.applyMarketListingEvent).toHaveBeenCalled();

    const fake = setup({ listedBy: SELLER });
    expect(await fake.run([log('PhunkBought', { phunkId: HASH, fromAddress: FAKE, toAddress: BUYER }, [['uint256', BigInt(1)]])])).toEqual([]);
    expect(fake.storageSvc.addEvents).not.toHaveBeenCalled();
    expect(fake.storageSvc.removeListing).not.toHaveBeenCalled();
  });
});
