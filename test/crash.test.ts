import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { Database } from '../src/exec/database.ts';
import { rowsOf, run, temporaryDatabase, withoutFsync } from './helpers.ts';

const CREATE = 'CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))';

/** Opens a database made of these exact files and returns the value of its only row. */
function recover(path: string, file: Buffer, log: Buffer): unknown {
  fs.writeFileSync(path, file);
  fs.writeFileSync(`${path}-wal`, log);
  const db = new Database(path);
  try {
    return rowsOf(db, 'SELECT a FROM t')[0][0];
  } finally {
    db.close();
    assert.equal(fs.statSync(`${path}-wal`).size, 0);
    assert.equal(fs.statSync(path).size % 4096, 0);
  }
}

test('truncating or flipping a bit at every offset of the log keeps exactly the intact commits', (t) => {
  withoutFsync(t);
  const path = temporaryDatabase(t);
  let db = new Database(path);
  run(db, CREATE, 'INSERT INTO t VALUES (1, 0)');
  db.close();
  const file = fs.readFileSync(path);

  // Commit n sets the value to n; ends[n] is where the log stood after it.
  db = new Database(path);
  const ends = [0];
  for (let n = 1; n <= 3; n++) {
    run(db, `UPDATE t SET a = ${n}`);
    ends.push(fs.statSync(`${path}-wal`).size);
  }
  const log = fs.readFileSync(`${path}-wal`);
  db.close();
  assert.equal(log.length, 3 * (9 + 4109 + 13));

  const target = `${path}.recovered.db`;
  const commitsBefore = (offset: number) => ends.findLastIndex((end) => end <= offset);
  for (let offset = 0; offset <= log.length; offset++) {
    assert.equal(recover(target, file, log.subarray(0, offset)), commitsBefore(offset), `cut at ${offset}`);
  }
  for (let offset = 0; offset < log.length; offset++) {
    const damaged = Buffer.from(log);
    damaged[offset] ^= 1 << (offset % 8);
    assert.equal(recover(target, file, damaged), commitsBefore(offset), `bit flipped at ${offset}`);
  }
});
