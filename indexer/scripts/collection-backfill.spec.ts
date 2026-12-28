import { main as importTransactions } from './backfill-collection';
import { main as importBlocks } from './hybrid-backfill-collection';
import { createImportClient } from './collection-import-db';
import { AppService } from '../src/app.service';
import { StorageService } from '../src/modules/storage/storage.service';
import type { AppConfigService } from '../src/config/config.service';
import type { Web3Service } from '../src/modules/shared/services/web3.service';
import type { BlockProcessingQueue } from '../src/modules/queue/queues/block-processing.queue';

jest.mock('dotenv', () => ({ config: jest.fn() }));

const hashId = '0x' + '1'.repeat(64);
const transferHash = '0x' + '2'.repeat(64);
const sha = 'a'.repeat(64);
const slug = 'sample';
const item = { id: hashId, index: 1, sha, name: 'Sample #1', attributes: [{ trait_type: 'Color', value: 'blue' }] };
const metadata = { name: 'Samples', slug, total_supply: 1, collection_items: [item] };
const row = { sha, slug, tokenId: 1, values: { Color: 'red' } };

function setup() {
  const state = {
    checkpoint: 100,
    existingCollection: false,
    attributes: [] as typeof row[],
    inscriptions: [] as Array<{ sha: string; hashId: string }>,
    missingHistory: false,
    failReplay: false,
    failedBlock: 0,
    writes: [] as Array<{ method: string; path: string; body: any }>,
  };
  jest.replaceProperty(process, 'env', {
    SUPABASE_URL: 'https://database.invalid', SUPABASE_SERVICE_ROLE: 'fixture',
    MARKET_ADDRESS_L1: '0x' + '0'.repeat(40), RPC_URL_L1: 'https://rpc.invalid',
  });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`exit ${code}`); });
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (url.host === 'rpc.invalid') {
      const result = { eth_blockNumber: '0xc8', eth_getCode: '0x', eth_getLogs: [] }[body.method];
      if (result === undefined) throw new Error(`Unexpected RPC method ${body.method}`);
      return Response.json({ jsonrpc: '2.0', id: body.id, result });
    }
    if (method !== 'GET') {
      state.writes.push({ method, path, body });
      if (path.endsWith('/blocks')) state.checkpoint = body.blockNumber;
      if (path.startsWith('/admin/') && (state.failReplay || body.blockNumber === state.failedBlock)) {
        return new Response('failed replay', { status: 400 });
      }
      if (method === 'PATCH') return Response.json({ sha });
      return new Response(null, { status: 201 });
    }
    if (path === '/metadata') return Response.json(metadata);
    if (path.endsWith('/blocks')) return Response.json([{ network: 11155111, blockNumber: state.checkpoint }]);
    if (path.endsWith('/status')) return Response.json({ current_block_number: 200 });
    if (path.endsWith('/attributes')) return Response.json(state.attributes);
    if (path.endsWith('/events_sepolia')) return Response.json([{ hashId }]);
    if (path.endsWith('/ethscriptions_sepolia')) {
      if (url.searchParams.has('collections_sepolia.notifications')) return Response.json([{ hashId }]);
      return Response.json(url.searchParams.has('sha') ? state.inscriptions : []);
    }
    if (path.endsWith('/collections_sepolia')) {
      return state.existingCollection ? Response.json({ slug }) : Response.json({ code: 'PGRST116' }, { status: 406 });
    }
    if (path.endsWith('/' + hashId)) {
      return Response.json({ result: state.missingHistory ? null : {
        transaction_hash: hashId, block_number: '150', transaction_index: '1',
        ethscription_transfers: [{ transaction_hash: transferHash, block_number: '195', transaction_index: '2' }],
      } });
    }
    throw new Error(`Unexpected request ${method} ${path}`);
  });
  return state;
}

async function run(main: () => Promise<void>, ...flags: string[]) {
  jest.replaceProperty(process, 'argv', [
    'node', 'script', '--network=sepolia', '--metadata=https://fixture.invalid/metadata',
    '--indexer-url=https://indexer.invalid', '--reindex-delay-ms=0',
    ...flags,
  ]);
  await main();
}

afterEach(() => jest.restoreAllMocks());

describe.each([['transaction', importTransactions], ['hybrid', importBlocks]] as const)('%s importer', (_name, main) => {
  it.each([false, true])('previews metadata and replay with zero mutations (existing=%s)', async existing => {
    const state = setup();
    state.existingCollection = existing;
    if (existing) state.attributes.push(row);
    await run(main, '--dry-run', ...(existing ? ['--force'] : []));
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Attributes to insert: ' + (existing ? '0, to update: 1' : '1, to update: 0')));
    expect(state.writes).toEqual([]);
  });

  it('imports a scoped history through chain head 200 and preserves checkpoint 100', async () => {
    const state = setup();
    await run(main, '--api-key=fixture');
    expect(state.writes.map(write => write.path)).toEqual([
      '/rest/v1/attributes', '/rest/v1/collections_sepolia',
      ...Array(2).fill(main === importBlocks ? '/admin/reindex-block' : '/admin/reindex-transaction'),
    ]);
    const replay = state.writes.slice(2).map(write => write.body);
    expect(replay).toEqual(main === importBlocks ? [{ blockNumber: 150 }, { blockNumber: 195 }] : [{ hash: hashId }, { hash: transferHash }]);
    expect(state.checkpoint).toBe(100);

    // An unrelated transfer lives at block 120, outside the import and the ten-block overlap at head.
    const storage = new StorageService({
      chain: { chainIdL1: 11155111 },
      supabase: { url: 'https://database.invalid', serviceRoleKey: 'fixture' },
    } as AppConfigService);
    const enqueue = jest.fn(async (_blockNumber: number) => {});
    const indexer = new AppService(
      { getBlock: async () => ({ number: 200n }) } as unknown as Web3Service,
      { addBlockToQueue: enqueue } as unknown as BlockProcessingQueue,
      null, storage, null, null, null,
    );
    await indexer.startBackfill(await storage.getLastBlock(11155111));
    expect(enqueue.mock.calls.filter(([block]) => block === 120)).toHaveLength(1);
  });

  it('reports a failed replay and preserves the live checkpoint', async () => {
    const state = setup();
    state.failReplay = true;
    const flags = main === importBlocks ? ['--catch-up'] : [];
    await expect(run(main, '--api-key=fixture', ...flags)).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('failed'), expect.objectContaining({ message: expect.stringContaining('Replay failed') }));
    expect(state.checkpoint).toBe(100);
    if (main === importBlocks) expect(state.writes.every(write => write.path === '/admin/reindex-block')).toBe(true);
  });
});

it.each(['--dry-run', '--api-key=fixture'])('refuses a SHA from another collection even with --force (%s)', async mode => {
  const state = setup();
  state.attributes.push({ ...row, slug: 'other' });
  await expect(run(importTransactions, '--force', mode)).rejects.toThrow('exit 1');
  expect(console.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: expect.stringContaining('belongs to other #1') }));
  expect(state.writes).toEqual([]);
});

it('rejects an existing creation with the same SHA and a different ID', async () => {
  const state = setup();
  state.attributes.push(row);
  state.inscriptions.push({ sha, hashId: transferHash });
  await expect(run(importTransactions, '--force', '--api-key=fixture')).rejects.toThrow('exit 1');
  expect(console.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: expect.stringContaining('already indexed') }));
  expect(state.writes).toEqual([]);
});

it.each(['--dry-run', '--api-key=fixture'])('finishes history discovery before any writes (%s)', async mode => {
  const state = setup();
  state.missingHistory = true;
  await expect(run(importTransactions, mode)).rejects.toThrow('exit 1');
  expect(console.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ message: expect.stringContaining('Missing creation history') }));
  expect(state.writes).toEqual([]);
});

it('rejects an accidental preview write before sending the HTTP request', async () => {
  const state = setup();
  const { error } = await createImportClient(true).from('attributes').insert(row);
  expect(error?.message).toContain('Dry run blocked a Supabase POST');
  expect(state.writes).toEqual([]);
});

it('updates traits for the existing SHA without changing its collection or token ID', async () => {
  const state = setup();
  state.existingCollection = true;
  state.attributes.push(row);
  await run(importTransactions, '--force', '--api-key=fixture');
  expect(state.writes[0]).toEqual({
    method: 'PATCH', path: '/rest/v1/attributes', body: { values: { Color: 'blue' } },
  });
  const request = jest.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
  const filters = new URL(String(request[0])).searchParams;
  expect([filters.get('sha'), filters.get('slug'), filters.get('tokenId')]).toEqual([
    `eq.${sha}`, `eq.${slug}`, 'eq.1',
  ]);
});

it('keeps a bounded hybrid catch-up within the requested collection range', async () => {
  const state = setup();
  await run(importBlocks, '--catch-up', '--from-block=140', '--to-block=160', '--api-key=fixture');
  expect(state.writes).toEqual([{ method: 'POST', path: '/admin/reindex-block', body: { blockNumber: 150 } }]);
  expect(state.checkpoint).toBe(100);
});

it('reports an earlier replay failure when a later sale pauses the collection', async () => {
  const state = setup();
  state.failedBlock = 150;
  await expect(run(importBlocks, '--catch-up', '--stop-after-sale', '--api-key=fixture')).rejects.toThrow('exit 1');
  expect(console.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    message: expect.stringContaining('Failed blocks: 150'),
  }));
  expect(console.log).not.toHaveBeenCalledWith(expect.stringContaining('Resume with'));
  expect(state.checkpoint).toBe(100);
});
