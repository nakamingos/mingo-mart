import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';

import worker, { IndexerMonitor, runIndexerCheck } from './indexer-monitor.ts';
import { mainnetPublic } from '../src/environments/mainnet-public.ts';

const minute = 60_000;
const settings = {
  DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/123/fixture-token',
};

function setup() {
  const state = new Map();
  const storage = {
    async get<T>(key: string): Promise<T | undefined> { return structuredClone(state.get(key)); },
    async put<T>(key: string, value: T) { state.set(key, structuredClone(value)); },
  };
  const check = (tick: number) => runIndexerCheck(storage, settings, tick * minute);
  const source = {
    head: 100, primaryStatus: 200, primaryRpcError: false, backupHead: 100, backupStatus: 200,
    indexed: 100, checkpointAvailable: true, webhookStatus: 200, retryAfter: '120',
  };
  const messages: string[] = [];
  const warnings = mock.method(console, 'warn', () => {});
  const requests = mock.method(globalThis, 'fetch', async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.href === new URL(mainnetPublic.rpcHttpProvider).href) {
      assert.equal(init?.method, 'POST');
      assert.equal(JSON.parse(String(init?.body)).method, 'eth_blockNumber');
      if (source.primaryStatus !== 200) return new Response(null, { status: source.primaryStatus });
      if (source.primaryRpcError) return Response.json({ error: { code: -32005, message: 'private-provider-details' } });
      return Response.json({ result: `0x${source.head.toString(16)}` });
    }
    if (url.origin === 'https://eth.drpc.org') {
      assert.equal(init?.method, 'POST');
      assert.equal(JSON.parse(String(init?.body)).method, 'eth_blockNumber');
      if (source.backupStatus !== 200) return new Response(null, { status: source.backupStatus });
      return Response.json({ result: `0x${source.backupHead.toString(16)}` });
    }
    if (url.origin === mainnetPublic.supabaseUrl) {
      assert.equal(init?.method ?? 'GET', 'GET');
      assert.equal(url.pathname, '/rest/v1/blocks');
      assert.equal(url.searchParams.get('network'), 'eq.1');
      assert.equal(new Headers(init?.headers).get('apikey'), mainnetPublic.supabaseKey);
      return source.checkpointAvailable ? Response.json([{ blockNumber: source.indexed }]) : new Response(null, { status: 503 });
    }
    assert.equal(url.href, settings.DISCORD_WEBHOOK_URL + '?wait=true');
    assert.equal(init?.method, 'POST');
    assert.equal(init?.redirect, 'manual');
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    messages.push(body.content);
    return new Response(null, { status: source.webhookStatus, headers: { 'retry-after': source.retryAfter } });
  });

  return { storage, check, source, messages, requests, warnings };
}

afterEach(() => mock.restoreAll());

test('alerts once after three consecutive checks over ten blocks and sends one recovery', async () => {
  const { source, messages, check } = setup();
  source.head = 110;
  await check(1);
  assert.equal(messages.length, 0);

  source.head = 112;
  await check(2);
  await check(3);
  assert.equal(messages.length, 0);
  await check(4);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /indexer behind.*Ethereum 112.*Mingo Mart 100.*12 blocks behind.*2 minutes/);
  await check(5);
  assert.equal(messages.length, 1);

  source.indexed = 111;
  await check(6);
  await check(7);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /indexer caught up.*1 block behind.*4 minutes/);
});

test('resets the streak when a check is missed and deduplicates overlapping cron deliveries', async () => {
  const { storage, source, messages, check, requests } = setup();
  source.head = 112;
  await check(1);
  await check(3);
  await check(4);
  assert.equal(messages.length, 0);

  const monitor = new IndexerMonitor({ storage }, settings);
  const binding = { getByName(name: string) { assert.equal(name, 'mainnet'); return monitor; } };
  await Promise.all([
    worker.scheduled({ scheduledTime: 5 * minute }, { MONITOR: binding }),
    worker.scheduled({ scheduledTime: 5 * minute }, { MONITOR: binding }),
  ]);
  assert.equal(messages.length, 1);
  assert.equal(requests.mock.callCount(), 9);
});

test('uses the backup for HTTP errors, RPC errors, and stale heads while continuing to detect lag', async () => {
  const { source, messages, check, warnings } = setup();
  source.backupHead = 112;
  source.primaryStatus = 429;
  await check(1);
  source.primaryStatus = 200;
  source.primaryRpcError = true;
  await check(2);
  source.primaryRpcError = false;
  source.head = 99;
  await check(3);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /indexer behind.*12 blocks behind/);
  const logs = warnings.mock.calls.flatMap(call => call.arguments).join('\n');
  assert.match(logs, /primary Ethereum RPC: HTTP 429/);
  assert.match(logs, /primary Ethereum RPC: JSON-RPC error -32005/);
  assert.match(logs, /primary Ethereum RPC: head 99 is older than checkpoint 100/);
  assert.doesNotMatch(logs, /private-provider-details/);
});

test('brief RPC outages send neither an alert nor a recovery message', async () => {
  const { source, messages, check, warnings } = setup();
  source.primaryStatus = 503;
  source.backupStatus = 502;
  for (let tick = 1; tick <= 4; tick++) await check(tick);
  source.backupStatus = 200;
  await check(5);
  assert.deepEqual(messages, []);
  assert.match(warnings.mock.calls.flatMap(call => call.arguments).join('\n'), /backup Ethereum RPC: HTTP 502/);
});

test('waits ten minutes to alert and reports restored checks separately from lag', async () => {
  const { source, messages, check } = setup();
  source.primaryStatus = 503;
  source.backupStatus = 502;
  for (let tick = 1; tick <= 10; tick++) await check(tick);
  assert.equal(messages.length, 0);
  await check(11);
  await check(12);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /health check unavailable.*10 minutes.*either Ethereum RPC/);

  source.primaryStatus = 200;
  source.head = 115;
  await check(13);
  await check(14);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /health check restored.*15 blocks behind/);
  await check(15);
  assert.equal(messages.length, 3);
  assert.match(messages[2], /indexer behind.*15 blocks behind/);
});

test('keeps a confirmed lag incident open through a check outage', async () => {
  const { source, messages, check } = setup();
  source.head = 115;
  for (let tick = 1; tick <= 3; tick++) await check(tick);
  source.primaryStatus = 503;
  source.backupStatus = 503;
  for (let tick = 4; tick <= 14; tick++) await check(tick);
  source.primaryStatus = 200;
  await check(15);
  await check(16);
  assert.equal(messages.length, 3);
  assert.match(messages[2], /health check restored.*15 blocks behind/);
  assert.doesNotMatch(messages[2], /caught up/);
  source.indexed = 115;
  await check(17);
  assert.equal(messages.length, 4);
  assert.match(messages[3], /indexer caught up.*0 blocks behind/);
});

test('alerts if checkpoint reads keep failing and recovers when both reads succeed', async () => {
  const { source, messages, check } = setup();
  source.checkpointAvailable = false;
  for (let tick = 1; tick <= 11; tick++) await check(tick);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /check unavailable.*Supabase checkpoint/);

  source.checkpointAvailable = true;
  await check(12);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /indexer health check restored/);
});

test('recognizes a confirmed lag alert stored by the previous release', async () => {
  const { storage, messages, check } = setup();
  await storage.put('health', {
    lastCheck: 3 * minute, issue: { kind: 'lag', since: minute, checks: 3 }, alertedSince: minute,
  });
  await check(4);
  assert.equal(messages.length, 1);
  assert.match(messages[0], /indexer caught up.*0 blocks behind/);
});

test('honors Discord retry-after and opens the incident only after a successful delivery', async ({ mock }) => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  const { source, messages, check } = setup();
  source.head = 112;
  source.webhookStatus = 429;
  await check(1);
  await check(2);
  await assert.rejects(check(3), /rate limited/);
  mock.timers.tick(minute);
  await check(4);
  assert.equal(messages.length, 1);
  source.webhookStatus = 200;
  mock.timers.tick(minute);
  await check(5);
  await check(6);
  assert.equal(messages.length, 2);
  assert.match(messages[1], /indexer behind/);
});

test('fails without fetching when the webhook secret is missing', async () => {
  const { storage, requests } = setup();
  await assert.rejects(runIndexerCheck(storage, {}, minute), /DISCORD_WEBHOOK_URL/);
  assert.equal(requests.mock.callCount(), 0);
});
