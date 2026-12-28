import assert from 'node:assert/strict';
import test from 'node:test';

import { groupVaults, verifyVault } from '../src/app/utils/vault-transfer.ts';

const first = { contract: '0xA', tokenId: '1234567890123456789', hashId: 'a' };
const second = { ...first, contract: '0xa', hashId: 'b' };
const members = [first, second].map(({ hashId }, i) => ({
  hashId, sha: 'sha' + i, slug: 'demo', tokenId: i,
}));
const [one] = groupVaults([first]);
const [both] = groupVaults([first, second]);
const balance = (id: string) => ({ coin: 'ethscription', id });
const metadata = {
  values: [balance('a')],
  ownershipInfo: { balances: [balance('b'), balance('a')], owner: 'owner' },
};

test('one or both selected shows every vault member exactly once, in stable order', () => {
  for (const vault of [one, both]) {
    assert.deepEqual(verifyVault(vault, 'owner', metadata, [...members].reverse(), 2), members);
  }
  assert.deepEqual(one.selected, ['a']);
  assert.deepEqual(both.selected, ['a', 'b']);
});

test('one group per contract and token, even when token numbers match across contracts', () => {
  const groups = groupVaults([first, second, first, { ...second, contract: '0xb' }, { ...first, tokenId: '2' }]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups[0], both);
  assert.deepEqual(groupVaults([]), []);
});

test('missing counts, truncated data, unknown assets and mismatched vaults block transfer', () => {
  for (const count of [null, 0, 1, 3]) {
    assert.throws(() => verifyVault(one, 'owner', metadata, members, count));
  }
  assert.throws(() => verifyVault(one, 'owner', metadata, [members[0]], 1));
  assert.throws(() => verifyVault(one, 'other', metadata, members, 2));
  assert.throws(() => verifyVault({ ...one, selected: ['missing'] }, 'owner', metadata, members, 2));
  for (const change of [{ tokenId: '2' }, { values: [balance('c')] }, { values: [{ coin: 'other' }] }]) {
    assert.throws(() => verifyVault(one, 'owner', { ...metadata, ...change }, members, 2));
  }
});
