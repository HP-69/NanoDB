import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Column } from '../src/catalog/schema.ts';
import { compareValues } from '../src/exec/condition.ts';
import { decodeRow, encodeRow } from '../src/exec/row.ts';

const COLUMNS: Column[] = [{ name: 'id', type: 'INT', size: 0 }, { name: 'name', type: 'TEXT', size: 6 }];

test('rows have the documented layout', () => {
  assert.equal(encodeRow(COLUMNS, [-2, 'héy']).toString('hex'), 'fffffffe' + '00000004' + '68c3a9790000');
});

test('rows survive a round trip', () => {
  for (const row of [[-2147483648, ''], [2147483647, 'abcdef'], [0, 'a\0b'], [1, '😀é']]) {
    assert.deepEqual(decodeRow(COLUMNS, encodeRow(COLUMNS, row)), row);
  }
});

test('TEXT is ordered by bytes, not by UTF-16 units', () => {
  assert.ok('\u{1F600}' < '\uFF5E');
  assert.ok(compareValues('\u{1F600}', '\uFF5E') > 0);
  assert.ok(compareValues('a', 'ab') < 0);
  assert.ok(compareValues('Z', 'a') < 0);
  assert.equal(compareValues('é', 'é'), 0);
});
