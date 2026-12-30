import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import type { AppConfigService } from './config.service';

/** Called before Nest starts queue consumers, replays or background jobs. */
export async function claimWriter(config: AppConfigService): Promise<void> {
  const network = config.chain.chainIdL1;
  const { url, serviceRoleKey } = config.supabase;
  const host = new URL(url).hostname;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host);
  if (network !== 1 || local) return;

  const directory = process.env.INDEXER_WRITER_DIRECTORY;
  if (!directory) throw new Error('Remote mainnet requires a writer directory and the writer lock. Start it through Compose.');
  const identityPath = join(directory, 'writer-id');
  let writerId: string;
  try {
    writerId = (await readFile(identityPath, 'utf8')).trim();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    writerId = randomUUID();
    const temporary = `${identityPath}.${writerId}`;
    await writeFile(temporary, writerId, { flag: 'wx', mode: 0o600, flush: true });
    await rename(temporary, identityPath);
  }

  const db = createClient(url, serviceRoleKey);
  const { error: insertError } = await db.from('indexer_writer_claims')
    .upsert({ network, writerId }, { onConflict: 'network', ignoreDuplicates: true });
  if (insertError) throw new Error(`Could not claim mainnet writer: ${insertError.message}`);
  const { data, error } = await db.from('indexer_writer_claims')
    .select('writerId').eq('network', network).single();
  if (error) throw new Error(`Could not read mainnet writer claim: ${error.message}`);
  if (data.writerId !== writerId) throw new Error('Another host holds the mainnet writer claim');
}
