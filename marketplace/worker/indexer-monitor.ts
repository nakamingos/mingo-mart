import { mainnetPublic } from '../src/environments/mainnet-public.ts';

const LAG_THRESHOLD = 10;
const CHECKS_TO_ALERT = 3;
const CHECK_INTERVAL_MS = 60_000;
const UNAVAILABLE_ALERT_MS = 10 * CHECK_INTERVAL_MS;
const BACKUP_RPC_URL = 'https://eth.drpc.org';
const STATE_KEY = 'health';

interface MonitorSettings {
  DISCORD_WEBHOOK_URL?: string;
  ETHEREUM_RPC_URL?: string;
}

interface StateStorage {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

interface MonitorEnvironment extends MonitorSettings {
  MONITOR: {
    getByName(name: string): { fetch(input: Request): Promise<Response> };
  };
}

type Observation = { head: number; indexed: number } | { unavailable: string };
type Issue = { kind: 'lag' | 'unavailable'; since: number; checks: number };

interface MonitorState {
  lastCheck: number;
  issue: Issue | null;
  alerts: Partial<Record<Issue['kind'], number>>;
  retryAfter?: number;
}

type LegacyMonitorState = Omit<MonitorState, 'alerts'> & { alertedSince: number | null };

function discordUrl(value?: string): URL {
  if (!value || !/^https:\/\/discord\.com\/api\/webhooks\/\d+\/[\w.-]+$/.test(value)) {
    throw new Error('Set DISCORD_WEBHOOK_URL to a Discord channel webhook');
  }
  const url = new URL(value);
  url.searchParams.set('wait', 'true');
  return url;
}

async function readChainHead(rpcUrl: string): Promise<number> {
  const signal = AbortSignal.timeout(8000);
  const response = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
    signal,
  }).catch(() => {
    throw new Error(signal.aborted ? 'request timed out' : 'network request failed');
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json().catch(() => {
    throw new Error(signal.aborted ? 'response timed out' : 'invalid JSON');
  }) as { result?: unknown; error?: { code?: number } } | null;
  if (Number.isSafeInteger(body?.error?.code)) throw new Error(`JSON-RPC error ${body?.error?.code}`);
  const result = body?.result;
  const height = typeof result === 'string' && /^0x[0-9a-f]+$/i.test(result) ? Number(result) : NaN;
  if (!Number.isSafeInteger(height) || height < 1) throw new Error('invalid block height');
  return height;
}

async function readCheckpoint(): Promise<number> {
  const url = new URL('/rest/v1/blocks?network=eq.1&select=blockNumber', mainnetPublic.supabaseUrl);
  const response = await fetch(url, {
    headers: { apikey: mainnetPublic.supabaseKey, 'cache-control': 'no-cache' },
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Could not read indexer checkpoint');
  const rows: unknown = await response.json();
  const height = Array.isArray(rows) && rows.length === 1 ? rows[0]?.blockNumber : NaN;
  if (!Number.isSafeInteger(height) || height < 1) throw new Error('Invalid indexer checkpoint');
  return height;
}

async function observe(settings: MonitorSettings): Promise<Observation> {
  const checkpoint = readCheckpoint().catch(() => null);
  const usableHead = async (rpcUrl: string, source: 'primary' | 'backup'): Promise<number | null> => {
    try {
      const [head, indexed] = await Promise.all([readChainHead(rpcUrl), checkpoint]);
      if (indexed !== null && head < indexed) throw new Error(`head ${head} is older than checkpoint ${indexed}`);
      return head;
    } catch (error) {
      // readChainHead reports only sanitized reasons, without URLs or provider response text.
      console.warn(`Indexer health check: ${source} Ethereum RPC: ${error instanceof Error ? error.message : 'request failed'}`);
      return null;
    }
  };
  const head = await usableHead(settings.ETHEREUM_RPC_URL || mainnetPublic.rpcHttpProvider, 'primary')
    ?? await usableHead(BACKUP_RPC_URL, 'backup');
  const indexed = await checkpoint;
  if (head === null || indexed === null) {
    const sources = [];
    if (head === null) sources.push('a reliable head from either Ethereum RPC');
    if (indexed === null) sources.push('the Supabase checkpoint');
    return { unavailable: `failed to read ${sources.join(' and ')}` };
  }

  return { head, indexed };
}

function elapsedMinutes(since: number, now: number): string {
  const minutes = Math.floor((now - since) / CHECK_INTERVAL_MS);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function heights({ head, indexed }: { head: number; indexed: number }): string {
  const lag = head - indexed;
  return `Ethereum ${head.toLocaleString('en-US')} · Mingo Mart ${indexed.toLocaleString('en-US')} · ${lag} block${lag === 1 ? '' : 's'} behind`;
}

/** Return a retry timestamp when Discord asks the monitor to back off. */
async function postWebhook(url: URL, content: string): Promise<number | undefined> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
    redirect: 'manual',
    signal: AbortSignal.timeout(8000),
  }).catch(() => { throw new Error('Discord webhook request failed'); });
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'));
    return Date.now() + Math.max(60, Number.isFinite(seconds) ? seconds : 60) * 1000;
  }
  if (!response.ok) throw new Error(`Discord webhook returned HTTP ${response.status}`);
}

export async function runIndexerCheck(storage: StateStorage, settings: MonitorSettings, checkedAt: number): Promise<void> {
  const previous = await storage.get<MonitorState | LegacyMonitorState>(STATE_KEY);
  if (previous && checkedAt <= previous.lastCheck) return;

  const webhook = discordUrl(settings.DISCORD_WEBHOOK_URL);
  const observation = await observe(settings);
  const kind = 'unavailable' in observation ? 'unavailable' : observation.head - observation.indexed > LAG_THRESHOLD ? 'lag' : null;
  const previousIssue = previous?.issue && previous.issue.kind === kind && checkedAt - previous.lastCheck === CHECK_INTERVAL_MS
    ? previous.issue : null;
  const issue: Issue | null = kind ? {
    kind,
    since: previousIssue?.since ?? checkedAt,
    checks: (previousIssue?.checks ?? 0) + 1,
  } : null;
  // Carry forward a legacy alert when its saved issue identifies the kind that triggered it.
  const alerts: MonitorState['alerts'] = previous && 'alerts' in previous ? { ...previous.alerts } : {};
  if (previous && 'alertedSince' in previous && previous.issue?.since === previous.alertedSince) {
    alerts[previous.issue.kind] = previous.alertedSince;
  }
  const state: MonitorState = {
    lastCheck: checkedAt,
    issue,
    alerts: { ...alerts },
    retryAfter: previous?.retryAfter,
  };
  await storage.put(STATE_KEY, state);
  if (state.retryAfter && Date.now() < state.retryAfter) return;

  const messages: string[] = [];
  if ('unavailable' in observation) {
    if (issue && alerts.unavailable === undefined && checkedAt - issue.since >= UNAVAILABLE_ALERT_MS) {
      messages.push(`**Mingo Mart indexer health check unavailable** · No reliable comparison for ${elapsedMinutes(issue.since, checkedAt)}. Latest check ${observation.unavailable}.`);
      alerts.unavailable = issue.since;
    }
  } else {
    if (alerts.unavailable !== undefined) {
      messages.push(`**Mingo Mart indexer health check restored** · ${heights(observation)}. Checks resumed after ${elapsedMinutes(alerts.unavailable, checkedAt)}.`);
      delete alerts.unavailable;
    }
    if (!issue && alerts.lag !== undefined) {
      messages.push(`**Mingo Mart indexer caught up** · ${heights(observation)}. Back within ${LAG_THRESHOLD} blocks after ${elapsedMinutes(alerts.lag, checkedAt)}.`);
      delete alerts.lag;
    } else if (issue && alerts.lag === undefined && issue.checks >= CHECKS_TO_ALERT) {
      messages.push(`**Mingo Mart indexer behind** · ${heights(observation)}. Lag has been above ${LAG_THRESHOLD} blocks for ${elapsedMinutes(issue.since, checkedAt)}.`);
      alerts.lag = issue.since;
    }
  }

  if (!messages.length) return;
  const retryAfter = await postWebhook(webhook, messages.join('\n'));
  if (retryAfter) {
    await storage.put(STATE_KEY, { ...state, retryAfter });
    throw new Error('Discord webhook rate limited the monitor');
  }
  await storage.put(STATE_KEY, { ...state, alerts, retryAfter: undefined });
}

export class IndexerMonitor {
  // Cron deliveries can overlap; recheck their timestamps after the earlier check finishes.
  private pending: Promise<unknown> = Promise.resolve();
  private readonly storage: StateStorage;
  private readonly env: MonitorSettings;

  constructor(context: { storage: StateStorage }, env: MonitorSettings) {
    this.storage = context.storage;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const timestamp = new URL(request.url).searchParams.get('time');
    const checkedAt = Number(timestamp);
    if (request.method !== 'POST' || !Number.isSafeInteger(checkedAt) || checkedAt < 1) {
      return new Response('Invalid scheduled check', { status: 400 });
    }

    const check = this.pending.then(() => runIndexerCheck(this.storage, this.env, checkedAt));
    this.pending = check.catch(() => {});
    await check;
    return new Response(null, { status: 204 });
  }
}

export default {
  async scheduled(event: { scheduledTime: number }, env: MonitorEnvironment): Promise<void> {
    const monitor = env.MONITOR.getByName('mainnet');
    const request = new Request(`https://indexer-monitor.internal/check?time=${event.scheduledTime}`, { method: 'POST' });
    const result = await monitor.fetch(request).catch(() => { throw new Error('Indexer monitor check failed'); });
    if (!result.ok) throw new Error(`Indexer monitor returned HTTP ${result.status}`);
  },
};
