import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Random, openDatabase, planOf, rowsOf, run, withoutFsync } from './helpers.ts';
import type { Row } from '../src/exec/row.ts';

test('the cheapest applicable plan wins', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, a INT, b INT, PRIMARY KEY (id))', 'CREATE INDEX t_a ON t (a)');
  for (const [where, plan] of [
    ['id = 1 AND a = 1 AND id > 0', 'POINT LOOKUP'],
    ['b = 1 AND (a = 2 AND id = 3)', 'POINT LOOKUP'],
    ['1 = id', 'POINT LOOKUP'],
    ['id > 5 AND a = 1', 'INDEX LOOKUP'],
    ['id > 5 AND b = 1', 'RANGE SCAN'],
    ['id != 5', 'FULL SCAN'],
    ['a > 5', 'FULL SCAN'],
    ['b = 5', 'FULL SCAN'],
    ['id = 1 OR a = 1', 'FULL SCAN'],
    ['NOT id = 1', 'FULL SCAN'],
    ['id = a', 'FULL SCAN'],
    ['1 = 1', 'FULL SCAN'],
  ]) assert.equal(planOf(db, `SELECT * FROM t WHERE ${where}`), plan, where);
  assert.equal(planOf(db, 'UPDATE t SET b = 1 WHERE id = 1'), 'POINT LOOKUP');
  assert.equal(planOf(db, 'DELETE FROM t WHERE a = 1'), 'INDEX LOOKUP');
});

test('EXPLAIN describes the plan without running the statement', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, s TEXT, PRIMARY KEY (id))', 'CREATE INDEX t_s ON t (s)', "INSERT INTO t VALUES (1, 'x')");
  const explain = (sql: string) => rowsOf(db, `EXPLAIN ${sql}`)[0][0];
  assert.equal(explain('DELETE FROM t WHERE id = 1'), 'POINT LOOKUP on t (id = 1)');
  assert.equal(explain("SELECT * FROM t WHERE s = 'it''s'"), "INDEX LOOKUP on t using t_s (s = 'it''s')");
  assert.equal(explain('SELECT * FROM t WHERE id > 1 AND 9 > id AND id <= 20'), 'RANGE SCAN on t (id >= 2 AND id <= 8)');
  assert.equal(explain('DELETE FROM t'), 'FULL SCAN on t');
  assert.equal(rowsOf(db, 'SELECT * FROM t').length, 1);
});

test('ranges at the edges of INT and contradictions are handled', (t) => {
  const db = openDatabase(t);
  run(db, 'CREATE TABLE t (id INT, PRIMARY KEY (id))');
  for (const id of [-2147483648, 0, 2147483647]) run(db, `INSERT INTO t VALUES (${id})`);
  const ids = (where: string) => rowsOf(db, `SELECT id FROM t WHERE ${where}`).flat();
  assert.deepEqual(ids('id > 2147483647'), []);
  assert.deepEqual(ids('id < -2147483648'), []);
  assert.deepEqual(ids('id >= 2147483647'), [2147483647]);
  assert.deepEqual(ids('id > 0 AND id < 0'), []);
  assert.deepEqual(ids('id = 0 AND id = 1'), []);
  assert.deepEqual(ids('id <= 0'), [-2147483648, 0]);
});

test('5000 random conditions: plan, full scan and an independent evaluator agree', (t) => {
  withoutFsync(t);
  const db = openDatabase(t);
  const random = new Random(42);
  const words = ['', 'a', 'ab', 'b', 'é', 'z'];
  run(db, 'CREATE TABLE t (id INT, a INT, s TEXT(8), b INT, PRIMARY KEY (id))',
    'CREATE INDEX t_a ON t (a)', 'CREATE INDEX t_s ON t (s)');
  const data: Row[] = [];
  for (let id = -100; id < 100; id += 1 + random.below(2)) {
    const row = [id, random.below(12) - 6, random.pick(words), random.below(12) - 6];
    data.push(row);
    run(db, `INSERT INTO t VALUES (${row[0]}, ${row[1]}, '${row[2]}', ${row[3]})`);
  }

  const operators: Record<string, (a: number | string, b: number | string) => boolean> = {
    '=': (a, b) => a === b, '!=': (a, b) => a !== b,
    '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b,
  };
  type Generated = { sql: string; matches: (row: Row) => boolean };
  const comparison = (): Generated => {
    const column = random.below(4);
    const name = ['id', 'a', 's', 'b'][column];
    const operator = random.below(2) ? '=' : random.pick(Object.keys(operators));
    const value = column === 2 ? random.pick(words) : column === 0 ? random.below(220) - 110 : random.below(14) - 7;
    const literal = typeof value === 'string' ? `'${value}'` : String(value);
    if (random.below(4) === 0) {
      return { sql: `${literal} ${operator} ${name}`, matches: (row) => operators[operator](value, row[column]) };
    }
    return { sql: `${name} ${operator} ${literal}`, matches: (row) => operators[operator](row[column], value) };
  };
  const condition = (depth: number): Generated => {
    const kind = depth === 0 ? 0 : random.below(5);
    if (kind === 0) return comparison();
    const left = condition(depth - 1);
    if (kind === 1) return { sql: `NOT (${left.sql})`, matches: (row) => !left.matches(row) };
    const right = condition(depth - 1);
    return kind === 2
      ? { sql: `(${left.sql} OR ${right.sql})`, matches: (row) => left.matches(row) || right.matches(row) }
      : { sql: `(${left.sql} AND ${right.sql})`, matches: (row) => left.matches(row) && right.matches(row) };
  };

  const plans = new Map<string, number>();
  let nonEmpty = 0;
  for (let i = 0; i < 5000; i++) {
    const { sql: where, matches } = condition(3);
    const sql = `SELECT * FROM t WHERE ${where}`;
    const planned = rowsOf(db, sql);
    assert.deepEqual(planned, rowsOf(db, sql, { forceFullScan: true }), sql);
    assert.deepEqual(planned, data.filter(matches), sql);
    plans.set(planOf(db, sql), (plans.get(planOf(db, sql)) ?? 0) + 1);
    if (planned.length > 0) nonEmpty++;
  }
  // Guard against a generator that never exercises some plan.
  assert.ok(nonEmpty > 1000);
  for (const plan of ['POINT LOOKUP', 'INDEX LOOKUP', 'RANGE SCAN', 'FULL SCAN']) {
    assert.ok((plans.get(plan) ?? 0) > 100, `${plan}: ${plans.get(plan)}`);
  }
});
