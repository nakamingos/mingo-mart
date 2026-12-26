import assert from 'node:assert/strict';
import test from 'node:test';

import { checkOpenSeaOrder } from '../src/app/utils/opensea-order.ts';

const WRAPPER = '0x8c3c0274c33f263f0a55d129cfc8eaa3667a9e8b';
const SELLER = '0xdf8671f53db260239e0ab0af114ac85a0f3ef028';
const FEES = '0x0000a26b00c1f0df003000390027140000faa719';
const ZERO = `0x${'0'.repeat(40)}`;
const NOW = 1_800_000_000;
const shown = { contract: WRAPPER, tokenId: '11855205353239791', seller: SELLER, price: '100' };

const eth = (amount: string, recipient: string, over = {}) =>
  ({ itemType: 0, token: ZERO, identifierOrCriteria: '0', startAmount: amount, endAmount: amount, recipient, ...over });
const offer = (over = {}) =>
  ({ itemType: 2, token: WRAPPER, identifierOrCriteria: shown.tokenId, startAmount: '1', endAmount: '1', ...over });
const order = (over = {}) => ({
  parameters: {
    offerer: SELLER, zone: ZERO, offer: [offer()], consideration: [eth('99', SELLER), eth('1', FEES)],
    orderType: 0, startTime: '1', endTime: String(NOW + 60), zoneHash: `0x${'0'.repeat(64)}`, salt: '0x3d', conduitKey: `0x${'1'.repeat(64)}`,
    totalOriginalConsiderationItems: 2, counter: '0', ...over,
  },
  signature: '0xab', extraData: '0x',
});
const refuses = (over: object, message: RegExp) => assert.throws(() => checkOpenSeaOrder(order(over), shown, NOW), message);

test('an order for the token on the page, at its price, is ready to fill', () => {
  const { value, order: ready } = checkOpenSeaOrder(order(), shown, NOW);
  assert.equal(value, 100n);
  assert.equal(ready.parameters.salt, 61n);
  assert.equal(ready.parameters.consideration[1].recipient, FEES);
  assert.equal(ready.extraData, '0x');
  // Addresses match whatever their case
  assert.equal(checkOpenSeaOrder(order({ offerer: SELLER.toUpperCase().replace('0X', '0x') }), shown, NOW).value, 100n);
});

test('an order for anything else is refused', () => {
  refuses({ offer: [offer({ identifierOrCriteria: '5' })] }, /something else/);
  refuses({ offer: [offer({ token: FEES })] }, /something else/);
  refuses({ offer: [offer({ itemType: 3 })] }, /something else/);
  refuses({ offer: [offer(), offer()] }, /something else/);
});

test('a different price, seller or currency is refused', () => {
  refuses({ consideration: [eth('99', SELLER), eth('2', FEES)] }, /has changed/);
  refuses({ consideration: [eth('99', SELLER)] }, /has changed/);
  refuses({ offerer: FEES }, /has changed/);
  refuses({ consideration: [eth('100', SELLER, { itemType: 1, token: WRAPPER })] }, /only be bought on OpenSea/);
  refuses({ consideration: [eth('100', SELLER, { endAmount: '900' })] }, /only be bought on OpenSea/);
});

test('an expired order or an unexpected answer is refused', () => {
  refuses({ endTime: String(NOW) }, /has ended/);
  for (const raw of [null, {}, { message: 'no' }, { ...order(), signature: '' }]) {
    assert.throws(() => checkOpenSeaOrder(raw, shown, NOW), /unexpected answer/);
  }
});
