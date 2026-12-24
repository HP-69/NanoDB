import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { CHECKPOINT_THRESHOLD, LEGACY_MAGIC, PAGE_SIZE, Pager } from '../src/storage/pager.ts';
import { crashCopy, temporaryDatabase, withoutFsync } from './helpers.ts';

function allocateFilled(pager: Pager, fill: number): number {
  const pageNo = pager.allocate();
  pager.writable(pageNo).fill(fill);
  return pageNo;
}

test('a new file has the documented header', (t) => {
  const path = temporaryDatabase(t);
  new Pager(path).close();
  const file = fs.readFileSync(path);
  assert.equal(file.length, PAGE_SIZE);
  assert.equal(file.toString('latin1', 0, 8), 'NANODB01');
  assert.equal(file.readUInt32BE(8), 4096);
  assert.equal(file.readUInt32BE(12), 1);
});

test('a file with the signature of earlier versions still opens, and keeps it', (t) => {
  const path = temporaryDatabase(t);
  new Pager(path).close();
  const file = fs.readFileSync(path);
  file.write(LEGACY_MAGIC, 0, 'latin1');
  fs.writeFileSync(path, file);

  let pager = new Pager(path);
  pager.begin();
  const pageNo = allocateFilled(pager, 7);
  pager.commit();
  pager.close();

  pager = new Pager(path);
  assert.deepEqual(pager.readable(pageNo), Buffer.alloc(PAGE_SIZE, 7));
  pager.close();
  assert.equal(fs.readFileSync(path).toString('latin1', 0, 8), 'MINIDB01');
});

test('committed pages survive close and reopen', (t) => {
  const path = temporaryDatabase(t);
  let pager = new Pager(path);
  pager.begin();
  const pageNo = allocateFilled(pager, 9);
  pager.commit();
  pager.close();
  assert.equal(fs.statSync(path).size, 2 * PAGE_SIZE);
  assert.equal(fs.statSync(`${path}-wal`).size, 0);

  pager = new Pager(path);
  assert.deepEqual(pager.readable(pageNo), Buffer.alloc(PAGE_SIZE, 9));
  pager.close();
});

test('rollback restores before-images and drops allocated pages', (t) => {
  const pager = new Pager(temporaryDatabase(t));
  pager.begin();
  const kept = allocateFilled(pager, 1);
  pager.commit();

  pager.begin();
  pager.writable(kept).fill(2);
  const dropped = allocateFilled(pager, 3);
  pager.rollback();
  assert.equal(pager.readable(kept)[0], 1);
  assert.equal(pager.pageCount, 2);
  assert.throws(() => pager.readable(dropped), /does not exist/);
  pager.close();
});

test('a statement can be undone without undoing its transaction', (t) => {
  const pager = new Pager(temporaryDatabase(t));
  pager.begin();
  const pageNo = allocateFilled(pager, 1);
  pager.beginStatement();
  pager.writable(pageNo).fill(2);
  allocateFilled(pager, 3);
  pager.rollbackStatement();
  assert.equal(pager.pageCount, 2);
  pager.commit();
  assert.equal(pager.readable(pageNo)[0], 1);
  pager.close();
});

test('pages cannot be modified outside a transaction', (t) => {
  const pager = new Pager(temporaryDatabase(t));
  assert.throws(() => pager.writable(0), /outside a transaction/);
  pager.close();
});

test('commits are synced to the log; read-only transactions touch nothing', (t) => {
  const path = temporaryDatabase(t);
  const pager = new Pager(path);
  const sync = t.mock.method(fs, 'fsyncSync');
  const write = t.mock.method(fs, 'writeSync');
  pager.begin();
  pager.readable(0);
  pager.commit();
  assert.equal(sync.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);

  pager.begin();
  allocateFilled(pager, 1);
  pager.commit();
  assert.equal(sync.mock.callCount(), 1);
  assert.equal(fs.statSync(`${path}-wal`).size, 9 + 2 * 4109 + 13);
  assert.equal(fs.statSync(path).size, PAGE_SIZE);
  pager.close();
});

test('the log is checkpointed only once it exceeds the threshold', (t) => {
  withoutFsync(t);
  const path = temporaryDatabase(t);
  const pager = new Pager(path);
  const walSize = () => fs.statSync(`${path}-wal`).size;
  pager.begin();
  for (let i = 0; i < CHECKPOINT_THRESHOLD - 1; i++) allocateFilled(pager, 1);
  pager.commit(); // Page 0 brings this to exactly the threshold.
  assert.ok(walSize() > 0);
  pager.begin();
  pager.writable(1).fill(2);
  pager.commit();
  assert.equal(walSize(), 0);
  assert.equal(fs.statSync(path).size, CHECKPOINT_THRESHOLD * PAGE_SIZE);
  pager.close();
});

test('a commit whose log write fails can be rolled back', (t) => {
  const pager = new Pager(temporaryDatabase(t));
  const mock = t.mock.method(fs, 'writeSync', () => { throw new Error('disk full'); });
  pager.begin();
  allocateFilled(pager, 1);
  assert.throws(() => pager.commit(), /disk full/);
  pager.rollback();
  assert.equal(pager.pageCount, 1);
  mock.mock.restore();
  pager.close();
});

test('a foreign file is rejected before its log is touched', (t) => {
  const path = temporaryDatabase(t);
  fs.writeFileSync(path, 'x'.repeat(PAGE_SIZE));
  fs.writeFileSync(`${path}-wal`, 'precious');
  assert.throws(() => new Pager(path), /not a NanoDB database/);
  assert.equal(fs.readFileSync(`${path}-wal`, 'utf8'), 'precious');
});

test('a log without its database is not silently discarded', (t) => {
  const path = temporaryDatabase(t);
  fs.writeFileSync(`${path}-wal`, 'precious');
  assert.throws(() => new Pager(path), /missing or empty/);
  assert.equal(fs.readFileSync(`${path}-wal`, 'utf8'), 'precious');
});

test('a half-written last page is repaired from the log, or reported without one', (t) => {
  const path = temporaryDatabase(t);
  const crashed = `${path}.crashed.db`;
  const pager = new Pager(path);
  pager.begin();
  const pageNo = allocateFilled(pager, 5);
  pager.commit();
  crashCopy(path, crashed);
  pager.close();

  fs.appendFileSync(crashed, Buffer.alloc(1234, 5));
  const recovered = new Pager(crashed);
  assert.deepEqual(recovered.readable(pageNo), Buffer.alloc(PAGE_SIZE, 5));
  recovered.close();
  assert.equal(fs.statSync(crashed).size, 2 * PAGE_SIZE);

  fs.appendFileSync(crashed, 'partial');
  assert.throws(() => new Pager(crashed), /not a multiple of 4096/);
  fs.truncateSync(crashed, PAGE_SIZE);
  assert.throws(() => new Pager(crashed), /expected 2 pages, found 1/);
});
