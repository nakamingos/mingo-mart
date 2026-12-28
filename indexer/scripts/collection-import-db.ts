import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { isDeepStrictEqual } from 'node:util';

const previewFetch: typeof fetch = (input, init) => {
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  if (!['GET', 'HEAD'].includes(method.toUpperCase())) {
    throw new Error(`Dry run blocked a Supabase ${method} request`);
  }
  return fetch(input, init);
};

export function createImportClient(dryRun: boolean) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE;
  if (!url || !key) throw new Error('Set SUPABASE_URL and SUPABASE_SERVICE_ROLE in .env.supabase');
  return createClient(url, key, dryRun ? { global: { fetch: previewFetch } } : {});
}

interface AttributeRow {
  sha: string;
  slug: string;
  tokenId: number;
  values: Record<string, unknown>;
}

interface AttributePlan {
  inserts: AttributeRow[];
  updates: AttributeRow[];
}

export async function planAttributes(
  db: SupabaseClient,
  tableSuffix: string,
  items: Array<AttributeRow & { hashId: string }>,
): Promise<AttributePlan> {
  const plan: AttributePlan = { inserts: [], updates: [] };
  const seen = new Set<string>();
  for (let start = 0; start < items.length; start += 50) {
    const batch = items.slice(start, start + 50);
    const shas = batch.map(item => item.sha);
    const { data: attributes, error } = await db.from('attributes')
      .select('sha,slug,tokenId,values').in('sha', shas);
    if (error) throw error;
    const stored = new Map(attributes.map(row => [row.sha, row]));

    // The traits are shared across networks, but creation transaction IDs are network-specific.
    const { data: inscriptions, error: idError } = await db.from(`ethscriptions${tableSuffix}`)
      .select('sha,hashId').in('sha', shas);
    if (idError) throw idError;
    const storedIds = new Map(inscriptions.map(row => [row.sha, row.hashId.toLowerCase()]));

    for (const { hashId, ...row } of batch) {
      if (seen.has(row.sha)) throw new Error(`Duplicate SHA ${row.sha} in collection metadata`);
      seen.add(row.sha);
      const existing = stored.get(row.sha);
      const storedId = storedIds.get(row.sha);
      if (storedId && storedId !== hashId) {
        throw new Error(`SHA ${row.sha} is already indexed as ${storedId}, different from ${hashId}`);
      }
      if (!existing) {
        plan.inserts.push(row);
      } else if (existing.slug !== row.slug || existing.tokenId !== row.tokenId) {
        throw new Error(`SHA ${row.sha} belongs to ${existing.slug} #${existing.tokenId}, requested for ${row.slug} #${row.tokenId}`);
      } else if (!isDeepStrictEqual(existing.values, row.values)) {
        plan.updates.push(row);
      }
    }
  }
  return plan;
}

export async function writeAttributes(db: SupabaseClient, plan: AttributePlan) {
  // A concurrent import claiming a new SHA must cause an insert conflict.
  if (plan.inserts.length) {
    const { error } = await db.from('attributes').insert(plan.inserts);
    if (error) throw error;
  }
  for (const row of plan.updates) {
    const { error } = await db.from('attributes').update({ values: row.values })
      .eq('sha', row.sha).eq('slug', row.slug).eq('tokenId', row.tokenId).select('sha').single();
    if (error) throw error;
  }
}
