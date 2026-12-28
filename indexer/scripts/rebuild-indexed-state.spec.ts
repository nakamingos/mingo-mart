import { main } from './rebuild-indexed-state-from-event-allowlist';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('dotenv', () => ({ config: jest.fn() }));

const expired = { txId: 'expired', txHash: 'offchain', blockNumber: null, txIndex: null, type: 'HashNoLongerForSale', venue: 'opensea' };
const created = { txId: 'creation', txHash: '0xabc', blockNumber: 17478950, txIndex: 87, type: 'created', venue: 'native-ethscriptions' };

it('exports the on-chain block inventory and counts off-chain history without mutating either', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rebuild-'));
  const file = join(dir, 'manifest.json');
  jest.replaceProperty(process, 'env', { SUPABASE_URL: 'https://fixture.invalid', SUPABASE_SERVICE_ROLE: 'fixture' });
  const fetch = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    expect(init?.method).toBe('GET');
    expect(new URL(String(input)).pathname).toBe('/rest/v1/events');
    return Response.json([created, expired]);
  });
  try {
    await main(['--manifest-only', '--manifest', file]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({
      eventCount: 2, unreplayableEventCount: 1, blocks: [17478950], venueCounts: { opensea: 1 },
    });
    await main(['--replay-only', '--manifest', file]);
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

it.each([[], ['--replay-only'], ['--dry-run'], ['--manifest-only']])(
  'rejects confirmed reset flags before any request or manifest change (%s)', async (...flags: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'rebuild-'));
    const file = join(dir, 'manifest.json');
    writeFileSync(file, 'existing inventory');
    const fetch = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('unexpected connection'));
    try {
      await expect(main([...flags, '--manifest', file, '--confirm-reset'])).rejects.toThrow('In-place rebuilds are disabled');
      expect(fetch).not.toHaveBeenCalled();
      expect(readFileSync(file, 'utf8')).toBe('existing inventory');
    } finally {
      rmSync(dir, { recursive: true });
    }
  },
);
afterEach(() => jest.restoreAllMocks());
