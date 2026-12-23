import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from '../src/exec/database.ts';

const ROWS = 100_000;
const GROUPS = 1000;
const AUTO_COMMITTED = 500;

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nanodb-bench-'));
const db = new Database(path.join(directory, 'bench.db'));

/** Runs `work` for i in [0, count) and prints how long each took on average. */
function measure(name: string, count: number, work: (i: number) => void): number {
  const start = performance.now();
  for (let i = 0; i < count; i++) work(i);
  const each = (performance.now() - start) / count;
  console.log(`${name.padEnd(44)} ${each.toFixed(4).padStart(10)} ms each ${Math.round(1000 / each).toLocaleString('en').padStart(10)}/s`);
  return each;
}

function insert(table: string, i: number): void {
  db.execute(`INSERT INTO ${table} VALUES (${i}, ${i % GROUPS}, 'user${i % GROUPS}')`);
}

function expectRows(sql: string, count: number): void {
  const result = db.execute(sql);
  if (result.kind !== 'rows' || result.rows.length !== count) throw new Error(`wrong result for ${sql}`);
}

try {
  for (const table of ['batched', 'single']) {
    db.execute(`CREATE TABLE ${table} (id INT, grp INT, name TEXT(32), PRIMARY KEY (id))`);
  }

  console.log(`Inserts (one commit for ${ROWS.toLocaleString('en')} rows, or one per row for ${AUTO_COMMITTED})`);
  db.execute('BEGIN');
  const start = performance.now();
  measure('  batched, before COMMIT', ROWS, (i) => insert('batched', i));
  db.execute('COMMIT');
  const batched = (performance.now() - start) / ROWS;
  const single = measure('  auto-committed', AUTO_COMMITTED, (i) => insert('single', i));
  console.log(`  batching is ${Math.round(single / batched)}x faster, COMMIT included\n`);

  console.log(`Lookups in ${ROWS.toLocaleString('en')} rows, ${ROWS / GROUPS} matches each`);
  const lookups = {
    INT: (i: number) => `SELECT * FROM batched WHERE grp = ${(i * 37) % GROUPS}`,
    TEXT: (i: number) => `SELECT * FROM batched WHERE name = 'user${(i * 37) % GROUPS}'`,
  };
  const unindexed = {
    INT: measure('  INT without an index', 10, (i) => expectRows(lookups.INT(i), ROWS / GROUPS)),
    TEXT: measure('  TEXT without an index', 10, (i) => expectRows(lookups.TEXT(i), ROWS / GROUPS)),
  };
  measure('  (creating the indexes)', 2, (i) => {
    db.execute(i === 0 ? 'CREATE INDEX by_grp ON batched (grp)' : 'CREATE INDEX by_name ON batched (name)');
  });
  for (const type of ['INT', 'TEXT'] as const) {
    const indexed = measure(`  ${type} with an index`, 1000, (i) => expectRows(lookups[type](i), ROWS / GROUPS));
    console.log(`  the ${type} index is ${Math.round(unindexed[type] / indexed)}x faster`);
  }
  measure('  by primary key', 10_000, (i) => expectRows(`SELECT * FROM batched WHERE id = ${(i * 7919) % ROWS}`, 1));
} finally {
  db.close();
  fs.rmSync(directory, { recursive: true, force: true });
}
