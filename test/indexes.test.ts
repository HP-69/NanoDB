import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fnv1a } from '../src/btree/keys.ts';
import { Random, openDatabase, planOf, rowsOf, run, withoutFsync } from './helpers.ts';

/** Finds different strings with equal hashes. 300,000 strings give about ten such pairs. */
function findCollisions(count: number): [string, string][] {
  const seen = new Map<number, string>();
  const collisions: [string, string][] = [];
  for (let i = 0; collisions.length < count; i++) {
    const text = `key${i}`;
    const hash = fnv1a(Buffer.from(text));
    const other = seen.get(hash);
    if (other !== undefined) collisions.push([other, text]);
    seen.set(hash, text);
  }
  return collisions;
}

test('values with colliding hashes are never confused', (t) => {
  withoutFsync(t);
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, s TEXT(20), PRIMARY KEY (id))', 'CREATE INDEX t_s ON t (s)');
  const ids = (s: string) => {
    const sql = `SELECT id FROM t WHERE s = '${s}'`;
    assert.equal(planOf(db, sql), 'INDEX LOOKUP');
    return rowsOf(db, sql).flat();
  };
  for (const [a, b] of findCollisions(3)) {
    assert.notEqual(a, b);
    run(db, 'DELETE FROM t',
      `INSERT INTO t VALUES (1, '${a}')`, `INSERT INTO t VALUES (2, '${b}')`, `INSERT INTO t VALUES (3, '${a}')`);
    assert.deepEqual(ids(a), [1, 3]);
    assert.deepEqual(ids(b), [2]);

    // Old and new index keys are identical here.
    run(db, `UPDATE t SET s = '${b}' WHERE id = 1`);
    assert.deepEqual(ids(a), [3]);
    assert.deepEqual(ids(b), [1, 2]);

    run(db, `DELETE FROM t WHERE s = '${b}'`);
    assert.deepEqual(ids(a), [3]);
    assert.deepEqual(ids(b), []);
  }
});

test('creating an index covers rows that already exist', (t) => {
  withoutFsync(t);
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))', 'BEGIN');
  for (let i = 0; i < 2000; i++) run(db, `INSERT INTO t VALUES (${i}, ${(i % 20) - 10})`);
  run(db, 'COMMIT', 'CREATE INDEX t_a ON t (a)');
  const sql = 'SELECT id FROM t WHERE a = -10';
  assert.equal(planOf(db, sql), 'INDEX LOOKUP');
  assert.deepEqual(rowsOf(db, sql).flat(), Array.from({ length: 100 }, (_, i) => i * 20));
});

test('an update may change the index it is reading from', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))', 'CREATE INDEX t_a ON t (a)', 'BEGIN');
  for (let i = 0; i < 1000; i++) run(db, `INSERT INTO t VALUES (${i}, 1)`);
  run(db, 'COMMIT');
  const result = db.execute('UPDATE t SET a = 2 WHERE a = 1');
  assert.equal(result.kind === 'done' && result.count, 1000);
  assert.equal(rowsOf(db, 'SELECT id FROM t WHERE a = 2').length, 1000);
  assert.equal(rowsOf(db, 'SELECT id FROM t WHERE a = 1').length, 0);
});

test('indexes stay in step through random changes and rollbacks', (t) => {
  withoutFsync(t);
  const db = openDatabase(t);
  const random = new Random(7);
  run(db, 'CREATE TABLE t (id INT, a INT, s TEXT(4), PRIMARY KEY (id))',
    'CREATE INDEX t_a ON t (a)', 'CREATE INDEX t_s ON t (s)');
  let model = new Map<number, [number, string]>();
  let saved: typeof model | null = null;
  for (let i = 0; i < 5000; i++) {
    const [id, a, other] = [random.below(300), random.below(8), random.below(8)];
    const s = `s${random.below(8)}`;
    const action = random.below(20);
    if (action < 9) {
      if (model.has(id)) assert.throws(() => db.execute(`INSERT INTO t VALUES (${id}, ${a}, '${s}')`), /duplicate/);
      else run(db, `INSERT INTO t VALUES (${id}, ${a}, '${s}')`);
      if (!model.has(id)) model.set(id, [a, s]);
    } else if (action < 13) {
      run(db, `UPDATE t SET a = ${other}, s = '${s}' WHERE a = ${a} AND id < ${id}`);
      for (const [key, [value]] of model) if (value === a && key < id) model.set(key, [other, s]);
    } else if (action < 17) {
      run(db, `DELETE FROM t WHERE s = '${s}' AND id > ${id}`);
      for (const [key, [, value]] of model) if (value === s && key > id) model.delete(key);
    } else if (saved === null) {
      run(db, 'BEGIN');
      saved = new Map(model);
    } else {
      const commit = random.below(2) === 0;
      run(db, commit ? 'COMMIT' : 'ROLLBACK');
      if (!commit) model = saved;
      saved = null;
    }
    const expected = (matches: (value: [number, string]) => boolean) =>
      [...model].filter(([, value]) => matches(value)).map(([key]) => key).sort((x, y) => x - y);
    assert.deepEqual(rowsOf(db, `SELECT id FROM t WHERE a = ${a}`).flat(), expected(([value]) => value === a));
    assert.deepEqual(rowsOf(db, `SELECT id FROM t WHERE s = '${s}'`).flat(), expected(([, value]) => value === s));
  }
});
