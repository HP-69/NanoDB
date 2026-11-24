import assert from 'node:assert/strict';
import { test } from 'node:test';
import { columnKey, decodeInt, encodeInt, fnv1a, indexKey, primaryKeyOf, tableKey } from '../src/btree/keys.ts';

const INTS = [-2147483648, -2147483647, -65536, -1, 0, 1, 65536, 2147483646, 2147483647];

test('encoded integers are unsigned, ordered and reversible', () => {
  assert.equal(encodeInt(-2147483648), 0);
  assert.equal(encodeInt(0), 0x80000000);
  assert.equal(encodeInt(2147483647), 0xffffffff);
  const encoded = INTS.map(encodeInt);
  assert.deepEqual(encoded, encoded.toSorted((a, b) => a - b));
  assert.deepEqual(encoded.map(decodeInt), INTS);
});

test('fnv1a matches the published test vectors', () => {
  assert.equal(fnv1a(Buffer.from('')), 0x811c9dc5);
  assert.equal(fnv1a(Buffer.from('a')), 0xe40c292c);
  assert.equal(fnv1a(Buffer.from('foobar')), 0xbf9cf968);
});

test('index keys sort by column value, then by primary key', () => {
  const keys = INTS.flatMap((value) => INTS.map((pk) => indexKey(columnKey(value), pk)));
  assert.deepEqual(keys, keys.toSorted((a, b) => (a < b ? -1 : 1)));
  for (const pk of INTS) {
    assert.equal(primaryKeyOf(tableKey(pk)), pk);
    assert.equal(primaryKeyOf(indexKey(columnKey('text'), pk)), pk);
  }
});
