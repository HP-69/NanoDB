import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runLine } from '../src/repl/repl.ts';
import { formatTable } from '../src/repl/table.ts';
import { openDatabase, run, temporaryDatabase } from './helpers.ts';

const ENTRY = fileURLToPath(new URL('../src/index.js', import.meta.url));

test('tables are aligned, with control characters escaped', () => {
  const columns = [{ name: 'id', type: 'INT' as const }, { name: 'name', type: 'TEXT' as const }];
  assert.equal(formatTable(columns, [[1, 'Zoë'], [-10, 'a\nb\x1b']]), [
    '+-----+----------+',
    '| id  | name     |',
    '+-----+----------+',
    '|   1 | Zoë      |',
    '| -10 | a\\nb\\x1b |',
    '+-----+----------+',
    '(2 rows)',
  ].join('\n'));
  assert.equal(formatTable(columns, []), '+----+------+\n| id | name |\n+----+------+\n(0 rows)');
});

test('meta commands', (t) => {
  const db = openDatabase(t);
  assert.equal(runLine(db, '.tables'), 'No tables');
  run(db, 'CREATE TABLE b (id INT, PRIMARY KEY (id))', 'CREATE TABLE a (id INT, x INT, PRIMARY KEY (id))',
    'CREATE INDEX a_x ON a (x)', 'INSERT INTO a VALUES (1, 2)');
  assert.equal(runLine(db, ' .tables '), 'a\nb');
  assert.equal(runLine(db, '.schema A'), 'CREATE TABLE a (id INT, x INT, PRIMARY KEY (id));\nCREATE INDEX a_x ON a (x);');
  assert.match(runLine(db, '.btree a'), /^table a .*\nleaf page \d+: 1 of 255 cells \(1\)\nindex a_x .*\nleaf page \d+: 1 of 510 cells \(0x80000002:1\)$/);
  assert.match(runLine(db, '.constants'), /page size: 4096/);
  assert.match(runLine(db, '.help'), /\.btree <table>/);
  assert.match(runLine(db, '.btree'), /^Error: usage/);
  assert.match(runLine(db, '.schema nope'), /^Error: no such table: nope/);
  assert.match(runLine(db, '.nope'), /^Error: unknown command/);
  assert.equal(runLine(db, '   '), '');
  assert.match(runLine(db, 'SELEC'), /^Error: .*\(line 1, column 1\)$/);
});

test('the program runs a script, stops at .exit and keeps the data', (t) => {
  const file = temporaryDatabase(t);
  const repl = (input: string) => spawnSync(process.execPath, [ENTRY, file.replace(/\.db$/, '')], { input, encoding: 'utf8' });
  const first = repl("CREATE TABLE t (id INT, s TEXT, PRIMARY KEY (id));\nINSERT INTO t VALUES (1, 'x');\n.exit\nDROP TABLE t;\n");
  assert.equal(first.stderr, '');
  assert.equal(first.status, 0);
  assert.equal(first.stdout, 'Table t created\n1 row inserted\n');
  const second = repl('SELECT * FROM t;');
  assert.equal(second.stdout, '+----+---+\n| id | s |\n+----+---+\n|  1 | x |\n+----+---+\n(1 row)\n');
});

test('a database that cannot be opened is reported', () => {
  const result = spawnSync(process.execPath, [ENTRY, path.join(path.dirname(ENTRY), 'missing-directory', 'x')], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /^Error: /);
});
