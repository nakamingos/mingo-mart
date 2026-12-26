import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import worker from './index.ts';

afterEach(() => mock.restoreAll());

test('www page requests redirect to HTTPS on the primary domain with paths and queries intact', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external request'); });
  const ASSETS = assets();
  for (const path of ['/', '/dickscriptions?og-preview=x', '/milk-and-honey/market/listings?sort=price']) {
    const response = await worker.fetch(new Request(`https://www.mingomart.net${path}`), { ASSETS });
    assert.equal(response.status, 308);
    assert.equal(response.headers.get('location'), `https://mingomart.net${path}`);
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(ASSETS.fetch.mock.callCount(), 0);
});

function assets() {
  return { fetch: mock.fn(async (_request: Request) => new Response('<app-root></app-root>')) };
}

test('normal collection and wallet visits use the app without fetching a preview', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external request'); });
  const ASSETS = assets();
  for (const path of ['/dickscriptions', '/milk-and-honey', '/mfsnep.eth']) {
    const request = new Request(`https://mingomart.net${path}`);
    const response = await worker.fetch(request, { ASSETS });
    assert.equal(await response.text(), '<app-root></app-root>');
    assert.equal(ASSETS.fetch.mock.calls.at(-1)?.arguments[0], request);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('collection bots receive the relay card, including legacy collection URLs', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => new Response('<title>Collection card</title>'));
  const ASSETS = assets();
  for (const path of ['/dickscriptions', '/curated/dickscriptions', '/dickscriptions/market/listings']) {
    const response = await worker.fetch(new Request(`https://mingomart.net${path}`, {
      headers: { 'user-agent': 'Discordbot' },
    }), { ASSETS, RELAY_URL: 'https://preview-relay.example' });
    assert.equal(fetch.mock.calls.at(-1)?.arguments[0], 'https://preview-relay.example/cards/collection/dickscriptions');
    assert.equal(await response.text(), '<title>Collection card</title>');
    assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  }
  assert.equal(ASSETS.fetch.mock.callCount(), 0);
});

test('item previews preserve X variants and HEAD responses', async () => {
  const hash = `0x${'ab'.repeat(32)}`;
  const fetch = mock.method(globalThis, 'fetch', async () => new Response('card'));
  const response = await worker.fetch(new Request(`https://mingomart.net/details/${hash}`, {
    method: 'HEAD', headers: { 'user-agent': 'Twitterbot' },
  }), { ASSETS: assets() });
  assert.equal(fetch.mock.calls[0].arguments[0], `https://relay.mingomart.net/cards/ethscription/${hash}?for=x`);
  assert.equal(await response.text(), '');
});

test('explicit preview requests and WhatsApp/2 use the X chat card', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => new Response('card'));
  for (const request of [
    new Request('https://mingomart.net/milk-and-honey?og-preview=xchat'),
    new Request('https://mingomart.net/milk-and-honey', { headers: { 'user-agent': 'WhatsApp/2' } }),
  ]) {
    await worker.fetch(request, { ASSETS: assets() });
    assert.equal(fetch.mock.calls.at(-1)?.arguments[0], 'https://relay.mingomart.net/cards/collection/milk-and-honey?for=xchat');
  }
});

test('failed or unavailable relay previews fall back to the app', async () => {
  for (const result of ['error', '404']) {
    mock.method(globalThis, 'fetch', async () => {
      if (result === 'error') throw new Error('Relay offline');
      return new Response('Not found', { status: 404 });
    });
    const response = await worker.fetch(new Request('https://mingomart.net/dickscriptions?og-preview'), { ASSETS: assets() });
    assert.equal(await response.text(), '<app-root></app-root>');
    mock.restoreAll();
  }
});

test('wallets, malformed paths and POST requests do not request cards', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external request'); });
  for (const path of ['/mfsnep.eth', '/%ZZ', '/admin', '/details/not-a-hash']) {
    await worker.fetch(new Request(`https://mingomart.net${path}?og-preview`), { ASSETS: assets() });
  }
  await worker.fetch(new Request('https://mingomart.net/dickscriptions?og-preview', { method: 'POST' }), { ASSETS: assets() });
  assert.equal(fetch.mock.callCount(), 0);
});

test('restricted crawlers cannot load filtered pages or wallets', async () => {
  const ASSETS = assets();
  for (const path of ['/dickscriptions?trait=Artist', '/mfsnep.eth', '/dickscriptions/market/listings']) {
    const response = await worker.fetch(new Request(`https://mingomart.net${path}`, {
      headers: { 'user-agent': 'Reflectionbot' },
    }), { ASSETS });
    assert.equal(response.status, 403);
  }
  assert.equal(ASSETS.fetch.mock.callCount(), 0);
});

test('restricted crawlers may read collection pages and verified collection items', async () => {
  const hash = `0x${'cd'.repeat(32)}`;
  mock.method(globalThis, 'fetch', async () => Response.json([{ hashId: hash }]));
  for (const path of ['/', '/dickscriptions', `/details/${hash}`]) {
    const response = await worker.fetch(new Request(`https://mingomart.net${path}`, {
      headers: { 'user-agent': 'Reflectionbot' },
    }), { ASSETS: assets() });
    assert.equal(response.status, 200);
  }
});

test('blocked crawlers get no page at all, not even the ones restricted crawlers may read', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => { throw new Error('Unexpected external request'); });
  const ASSETS = assets();
  for (const path of ['/', '/dickscriptions', `/details/0x${'cd'.repeat(32)}`, '/mfsnep.eth', '/dickscriptions?og-preview']) {
    const response = await worker.fetch(new Request(`https://mingomart.net${path}`, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)' },
    }), { ASSETS });
    assert.equal(response.status, 403);
  }
  assert.equal(ASSETS.fetch.mock.callCount(), 0);
  assert.equal(fetch.mock.callCount(), 0);
});

test('the relay is told which bot asked for a card', async () => {
  const fetch = mock.method(globalThis, 'fetch', async () => new Response('card'));
  for (const [userAgent, path, name] of [
    ['meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', '/dickscriptions', 'meta-externalagent'],
    ['facebookexternalhit/1.1 Facebot Twitterbot/1.0', '/dickscriptions', 'twitterbot+facebookexternalhit'],
    ['Mozilla/5.0', '/dickscriptions?og-preview', 'og-preview'],
  ]) {
    await worker.fetch(new Request(`https://mingomart.net${path}`, { headers: { 'user-agent': userAgent } }), { ASSETS: assets() });
    const { headers } = fetch.mock.calls.at(-1)?.arguments[1] as { headers: Record<string, string> };
    assert.equal(headers['x-preview-bot'], name);
  }
});
