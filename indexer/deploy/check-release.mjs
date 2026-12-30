const requiredPaths = [
  '/blocks',
  '/emblem_vault_pending',
  '/emblem_vault_resolved',
  '/indexed_payment_fills',
  '/indexer_writer_claims',
  '/rpc/apply_market_listing_event',
  '/rpc/apply_opensea_listing_change',
  '/rpc/apply_emblem_vault_movement',
  '/rpc/emblem_vault_items_at',
  '/rpc/save_paid_native_batch_transfer',
];

async function readDatabase(path, accept) {
  const { SUPABASE_URL_PROD: url, SUPABASE_SERVICE_ROLE_PROD: key } = process.env;
  if (!url || !key) throw new Error('Production database settings are missing');
  const response = await fetch(new URL(path, url), {
    headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: accept },
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Database check returned HTTP ${response.status}`);
  return response.json();
}

try {
  switch (process.argv[2]) {
    case 'schema': {
      const { paths } = await readDatabase('/rest/v1/', 'application/openapi+json');
      const missing = requiredPaths.filter(path => !Object.hasOwn(paths ?? {}, path));
      if (missing.length) throw new Error(`Missing database prerequisites: ${missing.join(', ')}`);
      await readDatabase('/rest/v1/blocks?select=blockHash,pendingBlockNumber,pendingBlockHash,cleanBlockHash,cleanBlockParentHash,pendingCleanBlockHash,manualReplayThrough,replayRequiredBlock&limit=0', 'application/json');
      break;
    }
    case 'checkpoint': {
      const [row] = await readDatabase('/rest/v1/blocks?network=eq.1&select=blockNumber', 'application/json');
      const height = row?.blockNumber;
      if (!Number.isSafeInteger(height) || height < 1) throw new Error('Mainnet checkpoint is missing or invalid');
      console.log(height);
      break;
    }
    default:
      throw new Error('Expected schema or checkpoint');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
