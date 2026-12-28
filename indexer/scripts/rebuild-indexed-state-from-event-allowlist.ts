#!/usr/bin/env ts-node

/** Export or inspect a mainnet event manifest. Staged recovery is described in the indexer README. */
import * as fs from 'fs';
import * as path from 'path';

import * as dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

type EventRow = {
  txHash: string;
  blockNumber: number | null;
  txIndex: number | null;
  type: string | null;
  venue: string | null;
};

type ManifestTx = {
  txHash: string;
  blockNumber: number;
  txIndex: number;
};

type RebuildManifest = {
  createdAt: string;
  sourceTable: 'events';
  eventCount: number;
  unreplayableEventCount?: number; // Absent from older manifests.
  txCount: number;
  blockCount: number;
  firstBlock: number | null;
  lastBlock: number | null;
  typeCounts: Record<string, number>;
  venueCounts: Record<string, number>;
  transactions: ManifestTx[];
  blocks: number[];
};

function parseArgs(args: string[]) {
  let manifestPath: string | undefined;
  let inspect = false;
  let manifestOnly = false;
  if (args.includes('--confirm-reset')) {
    throw new Error('In-place rebuilds are disabled. Use an isolated staging database (indexer/README.md).');
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    // Older dry-run commands supplied replay credentials. Inspection needs neither option.
    if (arg.startsWith('--indexer-url=') || arg.startsWith('--api-key=')) continue;
    if (arg === '--indexer-url' || arg === '--api-key') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) throw new Error(`${arg} requires a value.`);
      i++;
      continue;
    }
    if (arg === '--manifest' || arg.startsWith('--manifest=')) {
      manifestPath = arg === '--manifest' ? args[++i] : arg.slice('--manifest='.length);
      if (!manifestPath || manifestPath.startsWith('--')) throw new Error('--manifest requires a file path.');
    } else if (arg === '--replay-only' || arg === '--inspect') {
      inspect = true;
    } else if (arg === '--manifest-only') {
      manifestOnly = true;
    } else if (arg !== '--dry-run') {
      throw new Error(`Unknown option: ${arg.split('=')[0]}`);
    }
  }
  if (inspect && (!manifestPath || manifestOnly)) throw new Error('Inspection requires --manifest <path> without --manifest-only.');
  return { manifestPath, inspect };
}

function initSupabase() {
  dotenv.config({ path: '.env.mainnet' });
  dotenv.config({ path: '.env' });
  dotenv.config({ path: '.env.supabase' });

  if (process.env.CHAIN_ID_L1 && Number(process.env.CHAIN_ID_L1) !== 1) {
    throw new Error('This rebuild script is mainnet-only. Refusing to run with CHAIN_ID_L1 != 1.');
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE;

  if (!supabaseUrl || !supabaseKey) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE must be set.');
  }

  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false },
  });
}

function incrementCount(counts: Record<string, number>, key?: string | null) {
  const normalized = key || '(null)';
  counts[normalized] = (counts[normalized] || 0) + 1;
}

async function fetchAllEvents(supabase: ReturnType<typeof initSupabase>): Promise<EventRow[]> {
  const pageSize = 1000;
  const events: EventRow[] = [];
  let page = 0;

  while (true) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await supabase
      .from('events')
      .select('txHash, blockNumber, txIndex, type, venue')
      .order('blockNumber', { ascending: true })
      .order('txIndex', { ascending: true })
      .order('txId', { ascending: true })
      .range(from, to);

    if (error) throw error;
    if (!data?.length) break;

    events.push(...data as EventRow[]);
    if (data.length < pageSize) break;
    page++;
  }

  return events;
}

function buildManifest(events: EventRow[]): RebuildManifest {
  const typeCounts: Record<string, number> = {};
  const venueCounts: Record<string, number> = {};
  const transactionMap = new Map<string, ManifestTx>();

  let unreplayableEventCount = 0;
  events.forEach((event) => {
    incrementCount(typeCounts, event.type);
    incrementCount(venueCounts, event.venue);

    if (!event.txHash || event.blockNumber === null || event.txIndex === null) {
      unreplayableEventCount++;
      return;
    }
    const txHash = event.txHash.toLowerCase();
    if (!transactionMap.has(txHash)) {
      transactionMap.set(txHash, {
        txHash,
        blockNumber: Number(event.blockNumber),
        txIndex: Number(event.txIndex),
      });
    }
  });

  const transactions = Array.from(transactionMap.values()).sort((a, b) => {
    if (a.blockNumber !== b.blockNumber) return a.blockNumber - b.blockNumber;
    if (a.txIndex !== b.txIndex) return a.txIndex - b.txIndex;
    return a.txHash.localeCompare(b.txHash);
  });
  const blocks = Array.from(new Set(transactions.map((tx) => tx.blockNumber))).sort((a, b) => a - b);

  return {
    createdAt: new Date().toISOString(),
    sourceTable: 'events',
    eventCount: events.length,
    unreplayableEventCount,
    txCount: transactions.length,
    blockCount: blocks.length,
    firstBlock: blocks[0] || null,
    lastBlock: blocks[blocks.length - 1] || null,
    typeCounts,
    venueCounts,
    transactions,
    blocks,
  };
}

function defaultManifestPath() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  return path.resolve('temp', `event-rebuild-manifest-${timestamp}.json`);
}

function writeManifest(manifest: RebuildManifest, manifestPath: string) {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

function readManifest(manifestPath: string): RebuildManifest {
  return JSON.parse(fs.readFileSync(path.resolve(manifestPath), 'utf8')) as RebuildManifest;
}

function printManifestSummary(manifest: RebuildManifest) {
  console.log('\nManifest summary:');
  console.log(`  Events: ${manifest.eventCount}`);
  if (manifest.unreplayableEventCount !== undefined) {
    console.log(`  Events omitted from block replay: ${manifest.unreplayableEventCount}`);
  }
  console.log(`  Unique txs: ${manifest.txCount}`);
  console.log(`  Unique blocks: ${manifest.blockCount}`);
  console.log(`  Block range: ${manifest.firstBlock}-${manifest.lastBlock}`);
  console.log('  Type counts:', manifest.typeCounts);
  console.log('  Venue counts:', manifest.venueCounts);
}

export async function main(args: string[]) {
  const { manifestPath, inspect } = parseArgs(args);
  if (inspect) {
    console.log(`Inspecting saved manifest ${manifestPath}`);
    printManifestSummary(readManifest(manifestPath));
    return;
  }

  const manifest = buildManifest(await fetchAllEvents(initSupabase()));
  const output = path.resolve(manifestPath || defaultManifestPath());
  writeManifest(manifest, output);
  console.log(`Wrote manifest to ${output}`);
  printManifestSummary(manifest);
}

if (require.main === module) main(process.argv.slice(2)).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
