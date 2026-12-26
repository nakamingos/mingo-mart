/**
 * Makes public/emoji.json, the chat's emoji picker's list: each emoji and the words that find it,
 * by category. From emojibase-data (MIT, © Miles Johnson):
 *
 *   npm pack emojibase-data@16 && tar xzf emojibase-data-*.tgz
 *   node scripts/make-emoji.mjs package/en/data.json
 */
import { readFileSync, writeFileSync } from 'node:fs';

/** emojibase's groups (2, skin tones and hair, isn't for picking) */
const CATEGORIES = [
  { name: 'Smileys', groups: [0] },
  { name: 'People', groups: [1] },
  { name: 'Nature', groups: [3] },
  { name: 'Food', groups: [4] },
  { name: 'Travel', groups: [5] },
  { name: 'Activities', groups: [6] },
  { name: 'Objects', groups: [7] },
  { name: 'Symbols', groups: [8] },
  { name: 'Flags', groups: [9] },
];
/** Newer ones are blank boxes on many devices */
const NEWEST = 15;

const data = JSON.parse(readFileSync(process.argv[2], 'utf8'))
  .filter(({ version, group }) => version <= NEWEST && group !== undefined)
  .sort((a, b) => a.order - b.order);

const categories = CATEGORIES.map(({ name, groups }) => ({
  name,
  emoji: data.filter(({ group }) => groups.includes(group))
    .map(({ emoji, label, tags }) => [emoji, [...new Set([label, ...(tags ?? [])].join(' ').toLowerCase().split(' '))].join(' ')]),
}));

writeFileSync(new URL('../public/emoji.json', import.meta.url), JSON.stringify({
  source: 'emojibase-data, MIT License, Copyright (c) 2017-2019 Miles Johnson',
  categories,
}));
console.log(categories.map(({ name, emoji }) => `${name}: ${emoji.length}`).join(', '));
