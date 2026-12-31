import assert from 'node:assert/strict';
import test from 'node:test';
import { zeroAddress } from 'viem';
import type { Auction, MarketItem } from '../src/app/models/db.ts';
import { openSeaPurchases, type OpenSeaListingRow } from '../src/app/utils/opensea-purchase.ts';
import {
  bidWei, checkMarketOffer, ConfirmationUnknown, purchaseRow, requireSuccess, sameAuction, sameBasket,
} from '../src/app/utils/transaction-guards.ts';

const item = (hashId: string) => ({
  hashId, owner: 'market', prevOwner: 'seller',
  listing: { listedBy: 'seller', minValue: '100' },
}) as MarketItem;

test('the reviewed price is exact and independent of mutable listing data', () => {
  const a = item('a');
  const reviewed = purchaseRow(a, false);
  a.listing!.minValue = '900';
  assert.equal(reviewed.price, 100n);
  assert.equal(reviewed.eth, '0.0000000000000001');
  assert.equal(sameBasket([reviewed], [purchaseRow(a, false)]), false);
});

test('newly eligible, missing, duplicate, moved or changed items require review', () => {
  const a = purchaseRow(item('a'), false);
  const b = purchaseRow(item('b'), false);
  assert.ok(sameBasket([a,b], [b,a]));
  assert.ok(!sameBasket([a], [a,b]));
  assert.ok(!sameBasket([a,b], [a]));
  assert.ok(!sameBasket([a,b], [a,a]));
  for (const change of [{ owner: 'other' }, { seller: 'other' }, { venue: 'floored-market' as const }]) {
    assert.ok(!sameBasket([a,b], [{ ...a, ...change },b]));
  }
});

const wrapped = (hashId: string, tokenId: string) => ({
  selected: {
    ...item(hashId), owner: `vault-${tokenId}`, listing: null,
    externalListing: { venue: 'opensea', listedBy: 'holder', minValue: '829900000000000' },
  } as MarketItem,
  current: {
    hashId, owner: `vault-${tokenId}`,
    wrapped_ethscriptions: [{ wrapperContract: 'emblem', wrapperTokenId: tokenId, vaultAddress: `vault-${tokenId}`, wrappedOwner: 'holder' }],
    listings: [{ listedBy: 'holder', minValue: '829900000000000' }],
  } satisfies OpenSeaListingRow,
});

test('the For Sale checkout accepts one or several OpenSea vaults at the exact reviewed price', () => {
  const a = wrapped('a', '1');
  const b = wrapped('b', '2');
  for (const fixtures of [[a], [a, b]]) {
    const purchases = openSeaPurchases(fixtures.map(row => row.selected), fixtures.map(row => row.current), 'buyer', 'emblem');
    assert.equal(purchases.length, fixtures.length);
    assert.equal(purchases[0].seller, 'holder');
    assert.deepEqual(purchases.map(purchase => purchase.vault.tokenId), fixtures.map(row => row.current.wrapped_ethscriptions[0].wrapperTokenId));
    assert.equal(purchases.reduce((total, purchase) => total + purchase.price, 0n), 829900000000000n * BigInt(fixtures.length));
  }
});

test('OpenSea checkout charges once per vault and requires review when its token or contents change', () => {
  const a = wrapped('a', '1');
  const b = wrapped('b', '1');
  const [row] = openSeaPurchases([a.selected, b.selected], [a.current, b.current], 'buyer', 'emblem');
  assert.deepEqual(row.vault.selected, ['a', 'b']);
  assert.equal(row.price, 829900000000000n);
  const reviewed = { ...row, members: [a.selected, b.selected] };
  assert.ok(sameBasket([reviewed], [{ ...reviewed, members: [b.selected, a.selected] }]));
  assert.ok(!sameBasket([reviewed], [{ ...reviewed, members: [a.selected] }]));
  assert.ok(!sameBasket([reviewed], [{ ...reviewed, members: [a.selected, { ...b.selected, hashId: 'other' }] }]));
  assert.ok(!sameBasket([reviewed], [{ ...reviewed, vault: { ...row.vault, tokenId: '2' } }]));
  assert.ok(!sameBasket([reviewed], [{ ...reviewed, vault: { ...row.vault, selected: ['a'] } }]));
});

test('OpenSea checkout excludes own listings and stale price, custody, and holder data', () => {
  const { selected, current } = wrapped('a', '1');
  assert.deepEqual(openSeaPurchases([selected], [current], 'holder', 'emblem'), []);
  for (const change of [
    { owner: 'moved' },
    { listings: [{ ...current.listings[0], minValue: '9' }] },
    { wrapped_ethscriptions: [{ ...current.wrapped_ethscriptions[0], wrappedOwner: 'new-holder' }] },
    { wrapped_ethscriptions: [{ ...current.wrapped_ethscriptions[0], wrapperContract: 'unsupported' }] },
  ]) {
    assert.deepEqual(openSeaPurchases([selected], [{ ...current, ...change }], 'buyer', 'emblem'), []);
  }
});

test('native offers must match custody, hash, seller, exact wei and allowed buyer', () => {
  const row = purchaseRow(item('a'), false);
  const offer = { stored: true, 0: true, 1: 'a', 2: 'seller', 3: 100n, 4: zeroAddress as string };
  checkMarketOffer(row, offer, 'buyer');
  checkMarketOffer(row, { ...offer, 4: 'buyer' }, 'buyer');
  for (const changed of [{stored:false}, {0:false}, {1:'b'}, {2:'other'}, {3:101n}, {4:'other'}]) {
    assert.throws(() => checkMarketOffer(row, { ...offer, ...changed }, 'buyer'));
  }
  assert.throws(() => checkMarketOffer(row, undefined, 'buyer'));
});

test('bid or settlement cannot migrate to another auction or a changed leading bid', () => {
  const auction = {
    auctionId: 1, hashId: 'a', prevOwner: 'seller', bidder: 'leader', amount: '100',
    endTime: '2027-01-01', settled: false, minBidIncrementPercentage: 10, reservePrice: '1',
  } as Auction;
  assert.ok(sameAuction(auction, { ...auction }));
  assert.ok(!sameAuction(auction, null));
  for (const change of [
    { auctionId: 2 }, { hashId: 'b' }, { prevOwner: 'other' }, { bidder: 'other' },
    { amount: '101' }, { endTime: '2027-02-01' }, { settled: true }, { reservePrice: '101' },
  ]) assert.ok(!sameAuction(auction, { ...auction, ...change }));
});

test('bid input preserves wei without rounding or exponent conversion', () => {
  assert.equal(bidWei('0.000000000000000001'), 1n);
  assert.equal(bidWei('1.000000000000000001'), 1000000000000000001n);
  assert.equal(bidWei('1.2') - bidWei('1'), 200000000000000000n);
  for (const value of ['-1', '1e-18', '1.0000000000000000001', '']) assert.throws(() => bidWei(value));
});

test('completion requires success for the original transaction or its verified reprice', () => {
  const receipt = { status: 'success', transactionHash: 'original' };
  const other = { ...receipt, transactionHash: 'other' };
  requireSuccess('original', receipt);
  requireSuccess('original', other, { reason: 'repriced', hash: 'other' });
  assert.throws(() => requireSuccess('original', other), ConfirmationUnknown);
  assert.throws(() => requireSuccess('original', { ...receipt, status: 'reverted' }), /reverted/);
  for (const reason of ['cancelled','replaced']) {
    assert.throws(() => requireSuccess('original', other, { reason, hash: 'other' }));
  }
});
