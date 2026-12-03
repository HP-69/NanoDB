import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Select, Statement } from '../src/sql/ast.ts';
import { SqlError } from '../src/sql/errors.ts';
import { parse } from '../src/sql/parser.ts';
import { conditionToSql, statementToSql } from '../src/sql/printer.ts';
import { Random } from './helpers.ts';

/** The AST as plain data without positions, which differ once the text is reformatted. */
function shape(statement: Statement): unknown {
  return JSON.parse(JSON.stringify(statement, (key, value) => (key === 'position' ? undefined : value)));
}

function assertRoundTrip(sql: string): void {
  const statement = parse(sql);
  const printed = statementToSql(statement);
  assert.deepEqual(shape(parse(printed)), shape(statement), printed);
}

test('every statement survives AST -> SQL -> AST', () => {
  for (const sql of [
    'create table T (id int, name text, code text(10), primary key (id));',
    'CREATE INDEX i ON t (name)',
    'DROP TABLE t',
    "INSERT INTO t VALUES (-2147483648, 'it''s', '')",
    "INSERT INTO t (name, id) VALUES ('x', 2147483647)",
    'SELECT * FROM t',
    'SELECT a, b FROM t WHERE a = 1 AND NOT (b = 2 OR a != b)',
    "UPDATE t SET a = 1, b = 'x' WHERE 5 <= a",
    'DELETE FROM t WHERE NOT NOT a = 1',
    'EXPLAIN SELECT * FROM t',
    'EXPLAIN UPDATE t SET a = 1',
    'EXPLAIN DELETE FROM t WHERE a > 1',
    'BEGIN', 'commit', 'ROLLBACK;',
  ]) assertRoundTrip(sql);
});

test('NOT binds tighter than AND, which binds tighter than OR', () => {
  const same = (a: string, b: string) => {
    assert.deepEqual(shape(parse(`SELECT * FROM t WHERE ${a}`)), shape(parse(`SELECT * FROM t WHERE ${b}`)));
  };
  same('a = 1 OR b = 2 AND c = 3', 'a = 1 OR (b = 2 AND c = 3)');
  same('NOT a = 1 AND b = 2', '(NOT a = 1) AND b = 2');
  same('NOT a = 1 OR b = 2', '(NOT (a = 1)) OR b = 2');
});

test('random conditions survive the round trip', () => {
  const random = new Random(1);
  const operand = () => random.pick(['a', 'b', '7', '-7', "'x'", "'it''s'"]);
  const condition = (depth: number): string => {
    const kind = depth === 0 ? 0 : random.below(4);
    if (kind === 0) return `${operand()} ${random.pick(['=', '!=', '<', '<=', '>', '>='])} ${operand()}`;
    if (kind === 1) return `NOT ${condition(depth - 1)}`;
    const joined = `${condition(depth - 1)} ${random.pick(['AND', 'OR'])} ${condition(depth - 1)}`;
    return kind === 2 ? joined : `(${joined})`;
  };
  for (let i = 0; i < 2000; i++) assertRoundTrip(`SELECT * FROM t WHERE ${condition(5)}`);
});

test('errors point at the offending token', () => {
  for (const [sql, message, line, column] of [
    ['', /expected a statement, found end of input/, 1, 1],
    ['SELEC * FROM t', /expected a statement, found "SELEC"/, 1, 1],
    ['SELECT *\nFORM t', /expected FROM, found "FORM"/, 2, 1],
    ['SELECT * FROM t WHERE a', /expected a comparison operator, found end of input/, 1, 24],
    ['SELECT * FROM t WHERE (a = 1', /expected "\)"/, 1, 29],
    ['SELECT * FROM t; SELECT', /expected end of statement/, 1, 18],
    ['SELECT * FROM select', /expected a table name, found "SELECT"/, 1, 15],
    ['INSERT INTO t VALUES (2147483648)', /out of the INT range/, 1, 23],
    ['INSERT INTO t VALUES (-2147483649)', /out of the INT range/, 1, 23],
    ["INSERT INTO t VALUES (-'a')", /expected a number, found a string/, 1, 24],
    ['CREATE TABLE t (id INT)', /missing PRIMARY KEY/, 1, 23],
    ['CREATE TABLE t (id INT, PRIMARY KEY (id), PRIMARY KEY (id))', /only one primary key/, 1, 43],
    ['CREATE TABLE t (a TEXT(0), PRIMARY KEY (a))', /at least 1/, 1, 24],
    ['EXPLAIN INSERT INTO t VALUES (1)', /expected SELECT, UPDATE or DELETE/, 1, 9],
  ] as const) {
    assert.throws(() => parse(sql), (error: unknown) => {
      assert.ok(error instanceof SqlError, sql);
      assert.match(error.message, message);
      assert.deepEqual(error.position, { line, column }, sql);
      return true;
    });
  }
});

test('deep nesting is an error, while long chains are fine', () => {
  assert.throws(() => parse(`SELECT * FROM t WHERE ${'('.repeat(100_000)}`), /nested too deeply/);
  assert.throws(() => parse(`SELECT * FROM t WHERE ${'NOT '.repeat(100_000)} a = 1`), /nested too deeply/);
  const chain = Array.from({ length: 20_000 }, (_, i) => `a = ${i}`).join(' OR ');
  const { where } = parse(`SELECT * FROM t WHERE ${chain}`) as Select;
  assert.equal(conditionToSql(where!), chain);
});

test('mutated statements either parse or raise SqlError', () => {
  const random = new Random(2);
  const seeds = [
    'CREATE TABLE t (id INT, name TEXT(20), PRIMARY KEY (id));',
    "INSERT INTO t (id, name) VALUES (-1, 'it''s');",
    "SELECT id, name FROM t WHERE NOT (id >= 1 AND name != 'x') OR id < 5",
  ];
  const noise = ["'", '(', ')', ',', '-', ' ', '\n', '=', '!', '9', 'x', ';', '\0', 'é', 'AND', 'NOT'];
  for (let i = 0; i < 20_000; i++) {
    let sql = random.pick(seeds);
    for (let edits = 1 + random.below(3); edits > 0; edits--) {
      const at = random.below(sql.length + 1);
      sql = sql.slice(0, at) + (random.below(2) ? random.pick(noise) : '') + sql.slice(at + random.below(4));
    }
    try {
      parse(sql);
    } catch (error) {
      assert.ok(error instanceof SqlError, `${JSON.stringify(sql)}: ${error}`);
    }
  }
});
