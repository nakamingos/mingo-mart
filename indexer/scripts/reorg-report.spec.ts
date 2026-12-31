import { buildReorgReport } from './reorg-report';

const hash = (value: number) => `0x${value.toString(16).padStart(64, '0')}`;
const canonical = hash(100);
const orphan = hash(101);
const paid = hash(110);
const auction = hash(111);
const vault = hash(112);
const pendingTx = hash(113);
const pendingOnlyOrphan = hash(114);
const item = hash(120);
const vaultMember = hash(121);
const partialAuctionItem = hash(122);
const auctionHouse = '0x' + '11'.repeat(20);
const checkpoint = { blockNumber: 100, blockHash: orphan, pendingBlockNumber: null, pendingBlockHash: null };
const config = { databaseUrl: 'https://db.fixture.invalid', databaseKey: 'fixture', rpcUrl: 'https://rpc.fixture.invalid' };

function fixture(moveCheckpoint = false) {
  let checkpointReads = 0;
  const block = (number: number, blockHash: string, parentHash: string, transactions: string[]) =>
    ({ number: `0x${number.toString(16)}`, hash: blockHash, parentHash, transactions });
  const canonicalBlocks = {
    99: block(99, hash(99), hash(98), []),
    100: block(100, canonical, hash(99), [paid]),
    101: block(101, hash(102), canonical, []),
  };
  return jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === 'https://rpc.fixture.invalid') {
      expect(init.method).toBe('POST');
      const { method, params } = JSON.parse(String(init.body));
      switch (method) {
        case 'eth_chainId': return Response.json({ result: '0x1' });
        case 'eth_getBlockByNumber': return Response.json({
          result: params[0] === 'latest' ? canonicalBlocks[101] : canonicalBlocks[Number(params[0])],
        });
        case 'eth_getBlockByHash': return Response.json({
          result: params[0] === orphan ? block(100, orphan, hash(99), [paid, auction, vault]) : null,
        });
        default: throw new Error(`Unexpected RPC method ${method}`);
      }
    }

    expect(url.origin).toBe('https://db.fixture.invalid');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    if (url.searchParams.get('offset') !== '0') return Response.json([]);
    switch (url.pathname) {
      case '/rest/v1/blocks':
        checkpointReads++;
        return Response.json([moveCheckpoint && checkpointReads > 1 ? { ...checkpoint, blockHash: canonical } : checkpoint]);
      case '/rest/v1/events':
        return Response.json([
          { blockNumber: 100, blockHash: orphan, txId: 'paid-input', txHash: paid, hashId: item },
          { blockNumber: 100, blockHash: orphan, txId: 'auction-log', txHash: auction, hashId: item },
          { blockNumber: 100, blockHash: orphan, txId: 'vault-log', txHash: vault, hashId: vaultMember },
          { blockNumber: 100, blockHash: canonical, txId: 'canonical-input', txHash: paid, hashId: item },
          { blockNumber: 99, blockHash: '', txId: 'legacy-input', txHash: hash(130), hashId: item },
        ]);
      case '/rest/v1/indexed_payment_fills':
        expect(url.searchParams.get('sepolia')).toBe('eq.false');
        expect(url.searchParams.get('tx_hash')).toContain(paid);
        return Response.json([
          { sepolia: false, venue: 'native-ethscriptions', tx_hash: paid, log_index: -1 },
          { sepolia: false, venue: 'opensea', tx_hash: vault, log_index: 7 },
        ]);
      case '/rest/v1/auctionBids': return Response.json([{ txHash: auction, txId: 'orphan-bid', auctionId: 1, auctionHouse }]);
      case '/rest/v1/auctions':
        return Response.json(url.searchParams.has('auctionId') || url.searchParams.get('hashId')?.includes(partialAuctionItem)
          ? [{ auctionId: 1, auctionHouse, hashId: partialAuctionItem }] : []);
      case '/rest/v1/listings': return Response.json([{ hashId: item, venue: 'mingomart-market' }]);
      case '/rest/v1/ethscriptions': return Response.json([{ hashId: item }, { hashId: vaultMember }]);
      case '/rest/v1/wrapped_ethscriptions':
        return Response.json([{ hashId: vaultMember, wrapperTokenId: '12', wrapperContract: 'fixture', wrapperVenue: 'emblem-vault' }]);
      case '/rest/v1/emblem_vault_resolved': return Response.json([{ token_id: '12' }]);
      case '/rest/v1/emblem_vault_pending':
        expect(url.searchParams.get('movement->>blockNumber')).toContain('101');
        return Response.json([{ token_id: '12', tx_hash: pendingTx, movement: { blockHash: pendingOnlyOrphan, blockNumber: 101 } }]);
      default: throw new Error(`Unexpected database read ${url.pathname}`);
    }
  });
}

afterEach(() => jest.restoreAllMocks());

it('reports orphan rows and a paid transaction re-included on the replacement branch', async () => {
  fixture();
  const report = await buildReorgReport(config, ['--from-block', '99', '--to-block', '101']);
  expect(report.orphanedBlocks).toEqual(expect.arrayContaining([
    expect.objectContaining({ orphanHash: orphan, canonicalHash: canonical, sources: ['checkpoint', 'indexed event'] }),
    expect.objectContaining({ orphanHash: pendingOnlyOrphan, sources: ['pending vault movement'] }),
  ]));
  expect(report.orphanedEvents.map(event => event.txId)).toEqual(['paid-input', 'auction-log', 'vault-log']);
  expect(report.affectedItemHashes).toContain(partialAuctionItem);
  expect(report.transactions).toContainEqual({ txHash: paid, canonicalInRange: { blockNumber: 100, blockHash: canonical } });
  expect(report.rowsToReview).toMatchObject({
    listings: [{ hashId: item }],
    auctions: [{ auctionId: 1 }],
    auctionBids: [{ txId: 'orphan-bid' }],
    wraps: [{ hashId: vaultMember }],
    pendingVaultMovements: [{ tx_hash: pendingTx }],
    paymentClaims: [
      { tx_hash: paid, log_index: -1 },
      { tx_hash: vault, log_index: 7 },
    ],
  });
  expect(report.coverage.eventsWithoutVerifiableHash).toEqual(['legacy-input']);
  expect(report.coverage.orphanBlocksUnavailableFromRpc).toEqual([pendingOnlyOrphan]);
});

it('rejects a report when the saved checkpoint moves during the read', async () => {
  fixture(true);
  await expect(buildReorgReport(config, ['--from-block', '99', '--to-block', '101'])).rejects.toThrow('checkpoint or canonical range moved');
});

it('rejects a range that omits the halted checkpoint', async () => {
  fixture();
  await expect(buildReorgReport(config, ['--from-block', '99', '--to-block', '99'])).rejects.toThrow('include all hashed checkpoints');
});
