import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlError } from '../src/sql/errors.ts';
import { openDatabase, rowsOf, run, temporaryDatabase, withoutFsync } from './helpers.ts';
import { Database } from '../src/exec/database.ts';

test('insert, select, update and delete', (t) => {
  const db = openDatabase(t);
  run(db,
    'CREATE TABLE users (id INT, name TEXT(10), age INT, PRIMARY KEY (id))',
    "INSERT INTO users VALUES (2, 'Bob', 25)",
    "insert into USERS (AGE, id, name) values (30, -1, 'Ann')",
    "INSERT INTO users VALUES (3, 'Cid', 25)");
  assert.deepEqual(rowsOf(db, 'SELECT * FROM users'), [[-1, 'Ann', 30], [2, 'Bob', 25], [3, 'Cid', 25]]);
  assert.deepEqual(rowsOf(db, 'SELECT age, ID, age FROM users WHERE id = 2'), [[25, 2, 25]]);

  assert.deepEqual(db.execute("UPDATE users SET age = 26, name = 'Rob' WHERE age = 25 AND id < 3"),
    { kind: 'done', message: '1 row updated', count: 1 });
  assert.deepEqual(rowsOf(db, 'SELECT * FROM users WHERE id = 2'), [[2, 'Rob', 26]]);

  assert.deepEqual(db.execute('DELETE FROM users WHERE age >= 26'), { kind: 'done', message: '2 rows deleted', count: 2 });
  assert.deepEqual(rowsOf(db, 'SELECT id FROM users'), [[3]]);
});

test('data, schema and indexes persist', (t) => {
  withoutFsync(t);
  const path = temporaryDatabase(t);
  const first = new Database(path);
  run(first, 'CREATE TABLE t (v TEXT, id INT, PRIMARY KEY (id))', 'CREATE INDEX t_v ON t (v)');
  for (let i = 0; i < 500; i++) run(first, `INSERT INTO t VALUES ('v${i % 7}', ${i})`);
  const schema = first.schema();
  first.close();

  const db = openDatabase(t, path);
  assert.deepEqual(db.schema(), schema);
  assert.deepEqual(schema, ['CREATE TABLE t (v TEXT(255), id INT, PRIMARY KEY (id));', 'CREATE INDEX t_v ON t (v);']);
  assert.equal(rowsOf(db, "SELECT id FROM t WHERE v = 'v3'").length, 71);
});

test('a dropped table can be created again, empty', (t) => {
  const db = openDatabase(t);
  const create = ['CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))', 'CREATE INDEX i ON t (a)'];
  run(db, ...create, 'INSERT INTO t VALUES (1, 1)', 'DROP TABLE t');
  assert.deepEqual(db.tableNames(), []);
  run(db, ...create);
  assert.deepEqual(rowsOf(db, 'SELECT * FROM t'), []);
});

test('invalid statements are rejected with a position and change nothing', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, s TEXT(3), PRIMARY KEY (id))', 'CREATE INDEX i ON t (s)', "INSERT INTO t VALUES (1, 'abc')");
  const columns = Array.from({ length: 17 }, (_, i) => `c${i} INT`).join(', ');
  for (const [sql, message, column] of [
    ['SELECT * FROM nope', /no such table: nope/, 15],
    ['SELECT * FROM i', /i is an index, not a table/, 15],
    ['SELECT nope FROM t', /no such column: t.nope/, 8],
    ["SELECT * FROM t WHERE id = 'x'", /cannot compare INT with TEXT/, 26],
    ['SELECT * FROM t WHERE id = s', /cannot compare INT with TEXT/, 26],
    ['INSERT INTO t VALUES (2)', /expected 2 values, found 1/, 23],
    ['INSERT INTO t (id) VALUES (2)', /missing a value for column s/, 13],
    ["INSERT INTO t (id, ID) VALUES (2, 3)", /duplicate column/, 20],
    ["INSERT INTO t VALUES ('x', 'y')", /column id is INT, but the value is TEXT/, 23],
    ["INSERT INTO t VALUES (2, 'abcd')", /too long for s TEXT\(3\): 4 bytes/, 26],
    ["INSERT INTO t VALUES (2, 'éé')", /4 bytes/, 26],
    ['UPDATE t SET id = 5', /cannot update primary key/, 14],
    ["UPDATE t SET s = 'a', s = 'b'", /duplicate column/, 23],
    ['CREATE TABLE T (id INT, PRIMARY KEY (id))', /table t already exists/, 14],
    ['CREATE TABLE i (id INT, PRIMARY KEY (id))', /index i already exists/, 14],
    ['CREATE TABLE u (a TEXT, PRIMARY KEY (a))', /must be an INT/, 38],
    ['CREATE TABLE u (a INT, PRIMARY KEY (b))', /no such column: b/, 37],
    ['CREATE TABLE u (a INT, A INT, PRIMARY KEY (a))', /duplicate column/, 24],
    [`CREATE TABLE u (${columns}, PRIMARY KEY (c0))`, /at most 16 columns/, 151],
    ['CREATE TABLE u (a INT, b TEXT(1347), PRIMARY KEY (a))', /1355 bytes; the maximum is 1354/, 14],
    [`CREATE TABLE ${'x'.repeat(65)} (a INT, PRIMARY KEY (a))`, /longer than 64 bytes/, 14],
    [`CREATE TABLE u (${'x'.repeat(33)} INT, PRIMARY KEY (x))`, /longer than 32 bytes/, 17],
    ['CREATE INDEX j ON t (id)', /primary key does not need an index/, 22],
  ] as const) {
    assert.throws(() => db.execute(sql), (error: unknown) => {
      assert.ok(error instanceof SqlError, `${sql}: ${error}`);
      assert.match(error.message, message);
      assert.deepEqual(error.position, { line: 1, column }, sql);
      return true;
    });
  }
  assert.throws(() => db.execute("INSERT INTO t VALUES (1, 'x')"), /duplicate primary key: t.id = 1/);
  assert.deepEqual(rowsOf(db, 'SELECT * FROM t'), [[1, 'abc']]);
});

test('the largest allowed row can be stored', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, s TEXT(1346), PRIMARY KEY (id))');
  for (let i = 0; i < 10; i++) run(db, `INSERT INTO t VALUES (${i}, '${String(i).repeat(1346)}')`);
  assert.deepEqual(rowsOf(db, 'SELECT s FROM t WHERE id = 9'), [['9'.repeat(1346)]]);
});
