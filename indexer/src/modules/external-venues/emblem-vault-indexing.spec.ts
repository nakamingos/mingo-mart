import { Logger } from '@nestjs/common';
import { encodeAbiParameters, encodeEventTopics, erc721Abi } from 'viem';
import { ExternalVenuesService } from './external-venues.service';
import { EMBLEM_VAULT_WRAPPER_ADDRESS_L1 as WRAPPER, OPENSEA_SEAPORT_ADDRESSES_L1, seaportL1 } from './external-venues.constants';
import type { EmblemVaultMovement } from './emblem-vault-movement';
import type { Event, WrappedEthscriptionUpsert } from '@/modules/storage/models/db';
import { fetchEmblemVaultWrapperTransactions } from '../../../scripts/hybrid-backfill-collection';

const ITEM_A = `0x${'aa'.repeat(32)}`;
const ITEM_B = `0x${'bb'.repeat(32)}`;
const SELLER = `0x${'11'.repeat(20)}` as const;
const BUYER = `0x${'22'.repeat(20)}` as const;
const VAULT = `0x${'33'.repeat(20)}`;
const TOKEN = 12n;
const PRICE = 1_000_000_000_000_000_000n;

const transferLog = {
  address: WRAPPER, logIndex: 5, data: '0x',
  topics: encodeEventTopics({ abi: erc721Abi, eventName: 'Transfer', args: { from: SELLER, to: BUYER, tokenId: TOKEN } }),
};

const inputs = seaportL1[0].inputs.filter(input => !input.indexed);
const saleLog = {
  address: [...OPENSEA_SEAPORT_ADDRESSES_L1][0], logIndex: 6,
  topics: encodeEventTopics({ abi: seaportL1, eventName: 'OrderFulfilled', args: { offerer: SELLER, zone: `0x${'00'.repeat(20)}` } }),
  data: encodeAbiParameters(inputs, [ITEM_A, BUYER, [
    { itemType: 2, token: WRAPPER, identifier: TOKEN, amount: 1n },
  ], [{ itemType: 0, token: `0x${'00'.repeat(20)}`, identifier: 0n, amount: PRICE, recipient: SELLER }]] as any),
};

const tx = { hash: `0x${'11'.repeat(32)}`, blockHash: `0x${'22'.repeat(32)}`, blockNumber: 100n, transactionIndex: 4, to: BUYER } as any;

function setup() {
  let members: WrappedEthscriptionUpsert[] = [];
  const history = new Map<string, Event>();
  let pending: { movement: EmblemVaultMovement; attempts: number }[] = [];
  let resolved = false;
  const fakeMetadata = {
    tokenId: String(TOKEN), addresses: [{ address: VAULT }],
    values: [{ coin: 'ethscription', id: ITEM_A }],
    ownershipInfo: { balances: [
      { coin: 'ethscription', id: ITEM_A.toUpperCase() }, { coin: 'ethscription', id: ITEM_B },
    ] },
  };
  const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json(fakeMetadata));
  const storage = {
    getWrappedEthscriptionsByWrapper: jest.fn(async () => members),
    isEmblemVaultResolved: jest.fn(async () => resolved),
    checkEthscriptionsExistsByHashIds: jest.fn(async (ids: string[]) => ids.map(hashId => ({ hashId }))),
    getItemsInEmblemVault: jest.fn(async () => [] as string[]),
    deferEmblemVaultMovement: jest.fn(async (movement: EmblemVaultMovement, attempts: number, _retryAt: Date) => {
      pending = [{ movement, attempts }];
    }),
    getPendingEmblemVaultMovements: jest.fn(async () => pending),
    applyEmblemVaultMovement: jest.fn(async (_tokenId, wraps: WrappedEthscriptionUpsert[], events: Event[]) => {
      members = wraps;
      resolved = true;
      for (const event of events) history.set(event.txId, event);
      pending = [];
    }),
  };
  const config = { chain: { chainIdL1: 1 }, features: { queue: 0 } };
  const service = new ExternalVenuesService(config as any, storage as any);
  return {
    run: () => service.processExternalVenueEvents(tx, { status: 'success', logs: [transferLog, saleLog] } as any, new Date(0)),
    retry: () => (service as any).retryEmblemVaultMovements(),
    fetch, history, storage, fakeMetadata, members: () => members, pending: () => pending,
  };
}

beforeAll(() => Logger.overrideLogger(false));
afterEach(() => jest.restoreAllMocks());

it('discovers the same wrapper sale as live indexing when only the second member is targeted', async () => {
  const fixture = setup();
  jest.replaceProperty(process, 'env', { ...process.env, ETHERSCAN_API_KEY: '' });
  const request = jest.fn().mockResolvedValue([
    { ...transferLog, transactionHash: tx.hash, blockNumber: '0x64', transactionIndex: '0x4' },
    { ...transferLog, transactionHash: tx.hash, blockNumber: '0x64', transactionIndex: '0x4' },
  ]);
  const params = {
    client: { request } as any,
    address: WRAPPER,
    fromBlock: 99,
    toBlock: 101,
    chunkSize: 3,
    collectionHashIds: new Set([ITEM_B]),
    metadataCache: new Map<string, string[] | null>(),
  };

  const discovered = await fetchEmblemVaultWrapperTransactions(params);
  expect(discovered).toEqual([{
    hash: tx.hash, block_number: 100, transaction_index: 4, sources: ['emblem-vault-wrapper-log'],
  }]);
  expect(params.metadataCache.get(String(TOKEN))).toEqual([ITEM_A, ITEM_B]);
  expect(await fetchEmblemVaultWrapperTransactions({
    ...params, collectionHashIds: new Set([`0x${'cc'.repeat(32)}`]),
  })).toEqual([]);
  expect(fixture.fetch).toHaveBeenCalledTimes(1);

  await fixture.run();
  expect([...fixture.history.values()]).toEqual(expect.arrayContaining([
    expect.objectContaining({ hashId: ITEM_B, to: BUYER, txHash: discovered[0].hash, blockNumber: discovered[0].block_number }),
  ]));
  expect(fixture.members().find(row => row.hashId === ITEM_B)?.wrappedOwner).toBe(BUYER);
});

it('retries a failed bundle write and records both members but only one paid sale', async () => {
  const fixture = setup();
  fixture.storage.applyEmblemVaultMovement.mockRejectedValueOnce(new Error('Second member write failed'));
  await expect(fixture.run()).rejects.toThrow('Second member write failed');
  expect(fixture.members()).toEqual([]);
  expect(fixture.history.size).toBe(0);

  await fixture.run();
  await fixture.run();
  expect(fixture.fetch).toHaveBeenCalledTimes(2);
  expect(fixture.members().map(row => [row.hashId, row.wrappedOwner])).toEqual([[ITEM_A, BUYER], [ITEM_B, BUYER]]);
  const events = [...fixture.history.values()];
  expect(events.filter(event => event.venue === 'emblem-vault')).toHaveLength(2);
  expect(events.filter(event => event.type === 'HashBought')).toEqual([
    expect.objectContaining({ venue: 'opensea', hashId: ITEM_A, value: PRICE.toString() }),
  ]);
});

it.each([503, 200])('keeps the movement pending after an unusable metadata response (%i)', async status => {
  const fixture = setup();
  let now = Date.now();
  jest.spyOn(Date, 'now').mockImplementation(() => now);
  fixture.fetch.mockResolvedValueOnce(Response.json({ unexpected: true }, { status }));
  await fixture.run();
  expect(fixture.pending()).toHaveLength(1);
  expect(fixture.pending()[0].movement.orders[0]?.price).toBe(PRICE.toString());
  expect(fixture.storage.applyEmblemVaultMovement).not.toHaveBeenCalled();
  expect(fixture.fetch.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);

  now += 60_000;
  await fixture.retry();
  expect(fixture.pending()).toEqual([]);
  expect(fixture.members()).toHaveLength(2);
  expect(fixture.history.size).toBe(3);
});

it('rechecks a legacy partial mapping and supplements metadata from current custody', async () => {
  const fixture = setup();
  fixture.fetch.mockResolvedValueOnce(Response.json({ ...fixture.fakeMetadata, ownershipInfo: undefined }));
  fixture.storage.getWrappedEthscriptionsByWrapper.mockResolvedValueOnce([{ hashId: ITEM_A }] as WrappedEthscriptionUpsert[]);
  fixture.storage.getItemsInEmblemVault.mockResolvedValueOnce([ITEM_B]);
  await fixture.run();
  expect(fixture.members().map(row => row.hashId)).toEqual([ITEM_A, ITEM_B]);
});
