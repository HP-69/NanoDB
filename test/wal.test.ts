import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { PAGE_SIZE, Wal, encodeTransaction, parseWal } from '../src/txn/wal.ts';
import { temporaryDatabase } from './helpers.ts';

const page = (fill: number) => Buffer.alloc(PAGE_SIZE, fill);

test('records have the documented layout', () => {
  const log = encodeTransaction(7n, [{ pageNo: 3, data: page(0xab) }]);
  assert.equal(log.length, 9 + 4109 + 13);
  assert.equal(log[0], 1);
  assert.equal(log.readBigUInt64BE(1), 7n);
  assert.equal(log[9], 2);
  assert.equal(log.readBigUInt64BE(10), 7n);
  assert.equal(log.readUInt32BE(18), 3);
  assert.deepEqual(log.subarray(22, 22 + PAGE_SIZE), page(0xab));
  const commit = 9 + 4109;
  assert.equal(log[commit], 3);
  assert.equal(log.readBigUInt64BE(commit + 1), 7n);
  assert.equal(log.readUInt32BE(commit + 9), zlib.crc32(log.subarray(0, commit + 9)));
});

test('parsing stops at the first damaged transaction, even if later ones are intact', () => {
  const parts = [1n, 2n, 3n].map((id) => encodeTransaction(id, [{ pageNo: Number(id), data: page(Number(id)) }]));
  assert.deepEqual(parseWal(Buffer.concat(parts)).map((txn) => txn.txid), [1n, 2n, 3n]);
  parts[1][100] ^= 1;
  assert.deepEqual(parseWal(Buffer.concat(parts)).map((txn) => txn.txid), [1n]);
});

test('a failed append is cut off, so later commits stay recoverable', (t) => {
  const path = temporaryDatabase(t);
  const wal = new Wal(path);
  wal.append([{ pageNo: 1, data: page(1) }]);

  const realWrite = fs.writeSync;
  const mock = t.mock.method(fs, 'writeSync', (fd: number, data: Buffer, offset: number, _length: number, position: number) => {
    if (offset > 0) throw new Error('disk full');
    return realWrite(fd, data, offset, 1000, position);
  });
  assert.throws(() => wal.append([{ pageNo: 1, data: page(2) }]), /disk full/);
  mock.mock.restore();

  wal.append([{ pageNo: 1, data: page(3) }]);
  wal.close();
  const pages = parseWal(fs.readFileSync(path)).map((txn) => txn.pages[0].data[0]);
  assert.deepEqual(pages, [1, 3]);
});
