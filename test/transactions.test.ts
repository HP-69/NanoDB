import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { Database } from '../src/exec/database.ts';
import { failAtWrite, openDatabase, rowsOf, run, temporaryDatabase, withoutFsync } from './helpers.ts';

const CREATE = 'CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))';

test('rollback undoes rows and schema changes', (t) => {
  const db = openDatabase(t);
  run(db, CREATE, 'INSERT INTO t VALUES (1, 1)', 'BEGIN',
    'UPDATE t SET a = 2', 'INSERT INTO t VALUES (2, 2)', 'CREATE INDEX t_a ON t (a)', 'CREATE TABLE u (id INT, PRIMARY KEY (id))');
  assert.equal(rowsOf(db, 'SELECT * FROM t WHERE a = 2').length, 2);
  run(db, 'ROLLBACK');
  assert.deepEqual(rowsOf(db, 'SELECT * FROM t'), [[1, 1]]);
  assert.deepEqual(db.tableNames(), ['t']);
  assert.deepEqual(db.schema().length, 1);

  run(db, 'BEGIN', 'DROP TABLE t', 'ROLLBACK');
  assert.deepEqual(rowsOf(db, 'SELECT * FROM t'), [[1, 1]]);
});

test('transaction statements are rejected in the wrong state', (t) => {
  const db = openDatabase(t);
  assert.throws(() => db.execute('COMMIT'), /no transaction is active/);
  assert.throws(() => db.execute('ROLLBACK'), /no transaction is active/);
  run(db, 'BEGIN');
  assert.throws(() => db.execute('BEGIN'), /already active/);
  run(db, 'COMMIT');
});

test('closing with an open transaction discards it', (t) => {
  const path = temporaryDatabase(t);
  const first = new Database(path);
  run(first, CREATE, 'BEGIN', 'INSERT INTO t VALUES (1, 1)');
  first.close();
  assert.deepEqual(rowsOf(openDatabase(t, path), 'SELECT * FROM t'), []);
});

for (const inTransaction of [false, true]) {
  test(`a statement failing at any write leaves no trace ${inTransaction ? 'inside' : 'outside'} a transaction`, (t) => {
    withoutFsync(t);
    for (const sql of [
      "INSERT INTO t VALUES (100, 1, 'x')",
      'UPDATE t SET a = 7 WHERE id > 3',
      'DELETE FROM t WHERE id > 3',
      'CREATE INDEX t_s ON t (s)',
      'CREATE TABLE u (id INT, PRIMARY KEY (id))',
      'DROP TABLE t',
    ]) {
      const db = openDatabase(t);
      run(db, 'CREATE TABLE t (id INT, a INT, s TEXT(200), PRIMARY KEY (id))', 'CREATE INDEX t_a ON t (a)', 'BEGIN');
      // 18 rows of 212 bytes fill a leaf, so the insert above also splits one.
      for (let i = 0; i < 18; i++) run(db, `INSERT INTO t VALUES (${i}, ${i % 3}, 'x')`);
      run(db, 'COMMIT');
      if (inTransaction) run(db, 'BEGIN', "UPDATE t SET s = 'kept' WHERE id = 0");

      const state = () => JSON.stringify([
        rowsOf(db, 'SELECT * FROM t'), rowsOf(db, 'SELECT * FROM t WHERE a = 1'),
        db.schema(), db.describeTrees('t'), db.constants(),
      ]);
      const before = state();
      let writes = 0;
      while (failAtWrite(t, db, sql, writes)) {
        assert.equal(state(), before, `${sql}, write ${writes}`);
        writes++;
      }
      assert.ok(writes >= 2, `${sql} made only ${writes} writes`);
      if (inTransaction) {
        run(db, 'ROLLBACK');
        assert.deepEqual(rowsOf(db, 'SELECT s FROM t WHERE id = 0'), [['x']]);
      }
    }
  });
}

test('a commit that cannot be written is rolled back', (t) => {
  const db = openDatabase(t);
  run(db, CREATE, 'BEGIN', 'INSERT INTO t VALUES (1, 1)');
  const mock = t.mock.method(fs, 'writeSync', () => { throw new Error('disk full'); });
  assert.throws(() => db.execute('COMMIT'), /disk full/);
  assert.throws(() => db.execute('INSERT INTO t VALUES (2, 2)'), /disk full/);
  mock.mock.restore();
  assert.deepEqual(rowsOf(db, 'SELECT * FROM t'), []);
  run(db, 'INSERT INTO t VALUES (3, 3)');
  assert.deepEqual(rowsOf(db, 'SELECT id FROM t'), [[3]]);
});
