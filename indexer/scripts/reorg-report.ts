#!/usr/bin/env ts-node

/** Read-only L1 fork inventory for the mainnet indexer's halted checkpoint. */
const HASH = /^0x[0-9a-f]{64}$/i;
const PAGE_SIZE = 500;
const LOOKUP_BATCH_SIZE = 40;
const MAX_BLOCKS = 128;

function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

interface Checkpoint {
  blockNumber: number;
  blockHash: string | null;
  pendingBlockNumber: number | null;
  pendingBlockHash: string | null;
}

interface IndexedEvent {
  blockNumber: number;
  blockHash: string | null;
  txHash: string;
  txId: string;
  txIndex: number;
  hashId: string;
  type: string;
  venue: string | null;
  from: string;
  to: string;
  value: string | null;
}

interface Block {
  number: number;
  hash: string;
  parentHash: string;
  transactions: string[];
}

interface Wrap {
  hashId: string;
  wrapperContract: string;
  wrapperTokenId: string;
  wrapperVenue: string;
}

interface PendingMovement {
  token_id: string;
  tx_hash: string;
  movement: { blockHash?: string; blockNumber?: number };
}

interface AuctionKey {
  auctionHouse: string;
  auctionId: number;
}

interface AuctionRow extends AuctionKey {
  hashId: string;
}

interface Config {
  databaseUrl: string;
  databaseKey: string;
  rpcUrl: string;
}

function databaseClient(config: Config) {
  return async function rows<T>(table: string, query: Record<string, string>): Promise<T[]> {
    const url = new URL(`/rest/v1/${table}`, config.databaseUrl);
    Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
    url.searchParams.set('limit', String(PAGE_SIZE));
    const result: T[] = [];
    while (true) {
      url.searchParams.set('offset', String(result.length));
      const response = await fetch(url, {
        method: 'GET',
        headers: { apikey: config.databaseKey, Authorization: `Bearer ${config.databaseKey}` },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`Read of ${table} failed with HTTP ${response.status}`);
      const page: unknown = await response.json();
      if (!Array.isArray(page)) throw new Error(`Unexpected response reading ${table}`);
      if (page.length === 0) return result;
      result.push(...page);
    }
  };
}

function rpcClient(url: string) {
  return async function rpc(method: 'eth_chainId' | 'eth_getBlockByNumber' | 'eth_getBlockByHash', params: unknown[] = []) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`${method} failed with HTTP ${response.status}`);
    const { result, error } = await response.json() as { result?: unknown; error?: { code: number } };
    if (error) throw new Error(`${method} failed (RPC code ${error.code})`);
    return result;
  };
}

function decodeBlock(data: unknown, label: string): Block {
  const block = data as { number?: unknown; hash?: unknown; parentHash?: unknown; transactions?: unknown } | null;
  const number = Number(block?.number);
  if (typeof block?.number !== 'string' || !/^0x[\da-f]+$/i.test(block.number)
      || !Number.isSafeInteger(number) || !isHash(block.hash) || !isHash(block.parentHash)
      || !Array.isArray(block.transactions) || !block.transactions.every(isHash)) {
    throw new Error(`Missing or invalid RPC block for ${label}`);
  }
  return {
    number, hash: block.hash.toLowerCase(), parentHash: block.parentHash.toLowerCase(),
    transactions: block.transactions.map(tx => tx.toLowerCase()),
  };
}

function parseScope(args: string[]) {
  const scope: { from?: number; to?: number } = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] === '--from-block' ? 'from' : args[i] === '--to-block' ? 'to' : null;
    const value = Number(args[i + 1]);
    if (!key || scope[key] !== undefined || !/^[0-9]+$/.test(args[i + 1]) || !Number.isSafeInteger(value) || value < 1) {
      throw new Error('Usage: reorg-report.ts [--from-block N] [--to-block N]');
    }
    scope[key] = value;
  }
  return scope;
}

async function inBatches<T, R>(values: T[], size: number, run: (batch: T[]) => Promise<R[]>) {
  const results: R[] = [];
  for (let offset = 0; offset < values.length; offset += size) {
    results.push(...await run(values.slice(offset, offset + size)));
  }
  return results;
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)].sort();
}

export async function buildReorgReport(config: Config, args: string[] = []) {
  const scope = parseScope(args);
  const rows = databaseClient(config);
  const rpc = rpcClient(config.rpcUrl);
  const getCheckpoint = async () => {
    const [checkpoint] = await rows<Checkpoint>('blocks', {
      select: 'blockNumber,blockHash,pendingBlockNumber,pendingBlockHash', network: 'eq.1',
    });
    if (!checkpoint) throw new Error('Mainnet checkpoint is missing');
    return checkpoint;
  };
  const blockAt = async (height: number) => {
    const block = decodeBlock(await rpc('eth_getBlockByNumber', [`0x${height.toString(16)}`, false]), String(height));
    if (block.number !== height) throw new Error(`RPC returned the wrong height for block ${height}`);
    return block;
  };

  if (Number(await rpc('eth_chainId')) !== 1) throw new Error('The RPC must be Ethereum mainnet');
  const checkpoint = await getCheckpoint();
  const anchors = [
    { height: checkpoint.blockNumber, hash: checkpoint.blockHash, source: 'checkpoint' },
    { height: checkpoint.pendingBlockNumber, hash: checkpoint.pendingBlockHash, source: 'pending checkpoint' },
  ].flatMap(anchor => anchor.height !== null && isHash(anchor.hash)
    ? [{ ...anchor, height: anchor.height, hash: anchor.hash }]
    : []);
  if (!anchors.length || anchors.some(anchor => !Number.isSafeInteger(anchor.height) || anchor.height < 1)) {
    throw new Error('No valid hashed mainnet checkpoint or pending block to compare');
  }

  const latest = decodeBlock(await rpc('eth_getBlockByNumber', ['latest', false]), 'latest');
  const firstAnchor = Math.min(...anchors.map(anchor => anchor.height));
  const lastAnchor = Math.max(...anchors.map(anchor => anchor.height));
  const fromBlock = scope.from ?? Math.max(1, firstAnchor - 31);
  const toBlock = scope.to ?? Math.min(latest.number, lastAnchor + 12);
  if (fromBlock > firstAnchor || toBlock < lastAnchor || toBlock > latest.number || toBlock - fromBlock + 1 > MAX_BLOCKS) {
    throw new Error(`Range must include all hashed checkpoints, end at or below the RPC head, and cover no more than ${MAX_BLOCKS} blocks`);
  }

  const heights = Array.from({ length: toBlock - fromBlock + 1 }, (_, i) => fromBlock + i);
  const blocks = await inBatches(heights, 8, batch => Promise.all(batch.map(blockAt)));
  if (blocks.some((block, i) => i > 0 && block.parentHash !== blocks[i - 1].hash)) {
    throw new Error('Canonical blocks changed during the scan; rerun the report');
  }
  const byHeight = new Map(blocks.map(block => [block.number, block]));
  function canonicalAt(height: number): Block {
    const block = byHeight.get(height);
    if (!block) throw new Error(`Indexed height ${height} is outside the canonical scan`);
    return block;
  }
  const boundedCanonicalTransactions = new Map(blocks.flatMap(block => block.transactions.map(txHash => [txHash, {
    blockNumber: block.number, blockHash: block.hash,
  }] as const)));

  const events = await rows<IndexedEvent>('events', {
    select: 'blockNumber,blockHash,txHash,txId,txIndex,hashId,type,venue,from,to,value',
    and: `(blockNumber.gte.${fromBlock},blockNumber.lte.${toBlock})`,
    order: 'txId.asc',
  });
  const withoutBlockHash = events.filter(event => !isHash(event.blockHash)).map(event => event.txId);
  const orphanedEvents = events.flatMap(event => isHash(event.blockHash)
    && event.blockHash.toLowerCase() !== canonicalAt(event.blockNumber).hash
    ? [{ ...event, blockHash: event.blockHash }] : []);

  function lookup<T>(table: string, column: string, values: string[], query: Record<string, string>) {
    return inBatches(unique(values), LOOKUP_BATCH_SIZE, batch => rows<T>(table, {
      ...query, [column]: `in.(${batch.join(',')})`,
    }));
  }

  const pendingInRange = await lookup<PendingMovement>('emblem_vault_pending', 'movement->>blockNumber', heights.map(String), {
    select: 'token_id,tx_hash,movement,attempts,retry_at', order: 'token_id.asc,tx_hash.asc',
  });
  const pendingVaultMovements = pendingInRange.flatMap(row => {
    const { blockHash, blockNumber } = row.movement ?? {};
    return isHash(blockHash) && blockNumber !== undefined && blockHash.toLowerCase() !== canonicalAt(blockNumber).hash
      ? [{ ...row, movement: { ...row.movement, blockHash, blockNumber } }] : [];
  });
  const orphanHashes = new Map<string, { number: number; sources: Set<string> }>();
  function markOrphan(height: number, hash: string, source: string) {
    const normalized = hash.toLowerCase();
    const entry = orphanHashes.get(normalized) ?? { number: height, sources: new Set() };
    entry.sources.add(source);
    orphanHashes.set(normalized, entry);
  }

  for (const anchor of anchors) {
    if (canonicalAt(anchor.height).hash !== anchor.hash.toLowerCase()) {
      markOrphan(anchor.height, anchor.hash, anchor.source);
    }
  }
  for (const event of orphanedEvents) markOrphan(event.blockNumber, event.blockHash, 'indexed event');
  for (const { movement } of pendingVaultMovements) {
    markOrphan(Number(movement.blockNumber), movement.blockHash, 'pending vault movement');
  }

  const orphanedBlocks = await inBatches([...orphanHashes], 8, batch => Promise.all(batch.map(async ([hash, evidence]) => {
    const raw = await rpc('eth_getBlockByHash', [hash, false]).catch(() => null);
    const block = raw ? decodeBlock(raw, hash) : null;
    if (block && (block.hash !== hash || block.number !== evidence.number)) {
      throw new Error(`Orphan block lookup disagrees at height ${evidence.number}`);
    }
    return {
      blockNumber: evidence.number, orphanHash: hash, canonicalHash: canonicalAt(evidence.number).hash,
      sources: [...evidence.sources], transactions: block?.transactions ?? null,
    };
  })));

  const transactionHashes = unique([
    ...orphanedEvents.map(event => event.txHash),
    ...orphanedBlocks.flatMap(block => block.transactions ?? []),
    ...pendingVaultMovements.map(movement => movement.tx_hash),
  ].filter(isHash).map(hash => hash.toLowerCase()));
  const affectedItems = unique(orphanedEvents.map(event => event.hashId).filter(isHash));
  const wrapQuery = {
    select: 'hashId,wrapperVenue,wrapperContract,wrapperTokenId,vaultAddress,wrappedOwner,active,wrappedAtBlock,unwrappedAtBlock,wrappedTxHash,unwrappedTxHash',
    order: 'wrapperVenue.asc,wrapperContract.asc,wrapperTokenId.asc,hashId.asc',
  };
  const paymentQuery = { select: 'sepolia,venue,tx_hash,log_index', sepolia: 'eq.false', order: 'venue.asc,tx_hash.asc,log_index.asc' };
  const [paymentClaims, auctionBids, itemWraps, mintedWraps, removedWraps, pendingWraps] = await Promise.all([
    lookup('indexed_payment_fills', 'tx_hash', transactionHashes, paymentQuery),
    lookup<AuctionKey>('auctionBids', 'txHash', transactionHashes, { select: '*', order: 'id.asc' }),
    lookup<Wrap>('wrapped_ethscriptions', 'hashId', affectedItems, wrapQuery),
    lookup<Wrap>('wrapped_ethscriptions', 'wrappedTxHash', transactionHashes, wrapQuery),
    lookup<Wrap>('wrapped_ethscriptions', 'unwrappedTxHash', transactionHashes, wrapQuery),
    lookup<Wrap>('wrapped_ethscriptions', 'wrapperTokenId', pendingVaultMovements.map(row => row.token_id).filter(id => /^\d+$/.test(id)),
      { ...wrapQuery, wrapperVenue: 'eq.emblem-vault' }),
  ]);
  const wraps = [...new Map([...itemWraps, ...mintedWraps, ...removedWraps, ...pendingWraps]
    .map(row => [[row.wrapperVenue, row.wrapperContract, row.wrapperTokenId, row.hashId].join(':'), row])).values()];
  // A bid can reach the database before its event. Follow its exact auction key too.
  const auctionKey = ({ auctionHouse, auctionId }: AuctionKey) => `${auctionHouse}:${auctionId}`;
  const bidAuctionKeys = new Set(auctionBids.map(auctionKey));
  const bidAuctionIds = auctionBids.filter(bid => Number.isSafeInteger(bid.auctionId)).map(bid => String(bid.auctionId));
  const [auctionsForBids, resolvedVaults] = await Promise.all([
    lookup<AuctionRow>('auctions', 'auctionId', bidAuctionIds, { select: '*', order: 'auctionHouse.asc,auctionId.asc' }),
    lookup('emblem_vault_resolved', 'token_id',
      [...pendingVaultMovements.map(row => row.token_id), ...wraps.filter(row => row.wrapperVenue === 'emblem-vault').map(row => row.wrapperTokenId)]
        .filter(id => /^\d+$/.test(id)), { select: 'token_id', order: 'token_id.asc' }),
  ]);
  const bidAuctions = auctionsForBids.filter(auction => bidAuctionKeys.has(auctionKey(auction)));
  const itemHashes = unique([...affectedItems, ...[...wraps, ...bidAuctions].map(row => row.hashId).filter(isHash)]);
  const [owners, listings, itemAuctions] = await Promise.all([
    lookup('ethscriptions', 'hashId', itemHashes, { select: 'hashId,slug,owner,prevOwner', order: 'hashId.asc' }),
    lookup('listings', 'hashId', itemHashes, { select: '*', order: 'hashId.asc,venue.asc' }),
    lookup<AuctionRow>('auctions', 'hashId', itemHashes, { select: '*', order: 'auctionHouse.asc,auctionId.asc' }),
  ]);
  const auctions = [...new Map([...itemAuctions, ...bidAuctions].map(row => [auctionKey(row), row])).values()];

  const [after, end] = await Promise.all([getCheckpoint(), blockAt(toBlock)]);
  if (JSON.stringify(after) !== JSON.stringify(checkpoint) || end.hash !== canonicalAt(toBlock).hash) {
    throw new Error('The checkpoint or canonical range moved during the report; keep the indexer stopped and rerun');
  }

  return {
    network: 1,
    fromBlock,
    toBlock,
    checkpoint,
    orphanedBlocks,
    orphanedEvents,
    transactions: transactionHashes.map(txHash => ({
      txHash, canonicalInRange: boundedCanonicalTransactions.get(txHash) ?? null,
    })),
    affectedItemHashes: itemHashes,
    rowsToReview: { owners, listings, auctions, auctionBids, wraps, pendingVaultMovements, resolvedVaults, paymentClaims },
    coverage: {
      eventsWithoutVerifiableHash: withoutBlockHash,
      orphanBlocksUnavailableFromRpc: orphanedBlocks.filter(block => block.transactions === null).map(block => block.orphanHash),
      notes: [
        'Re-inclusion is checked only within the reported canonical range.',
        'The report does not project the effects of transactions found only on the replacement chain.',
        'Rows to review are candidates. Compare their current state against a clean canonical replay before making repairs.',
        'A partially written block can affect rows without a corresponding indexed event. If the RPC lacks that orphan block, recover its transaction list from another source.',
        'This scan does not establish the full fork depth or the last common ancestor.',
      ],
    },
  };
}

export async function main(args: string[]) {
  if (args.length === 1 && args[0] === '--help') {
    console.log('Usage: reorg-report.ts [--from-block N] [--to-block N]\nRequires SUPABASE_URL, SUPABASE_SERVICE_ROLE, and RPC_URL_L1.');
    return;
  }
  const { SUPABASE_URL: databaseUrl, SUPABASE_SERVICE_ROLE: databaseKey, RPC_URL_L1: rpcUrl } = process.env;
  if (!databaseUrl || !databaseKey || !rpcUrl) throw new Error('Set SUPABASE_URL, SUPABASE_SERVICE_ROLE, and RPC_URL_L1');
  console.log(JSON.stringify(await buildReorgReport({ databaseUrl, databaseKey, rpcUrl }, args), null, 2));
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
