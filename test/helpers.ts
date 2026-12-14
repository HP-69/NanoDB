import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { Database } from '../src/exec/database.ts';
import type { ExecuteOptions } from '../src/exec/executor.ts';
import type { Row } from '../src/exec/row.ts';
import { Pager } from '../src/storage/pager.ts';

/** A directory that is removed when the test ends. */
export function temporaryDirectory(t: TestContext): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'nanodb-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

export function temporaryDatabase(t: TestContext): string {
  return path.join(temporaryDirectory(t), 'test.db');
}

/** Makes fsync a no-op, for tests that open thousands of databases and never lose power. */
export function withoutFsync(t: TestContext): void {
  t.mock.method(fs, 'fsyncSync', () => {});
}

/** Copies a database as a crash would leave it: whatever is on disk now, log included. */
export function crashCopy(from: string, to: string): void {
  for (const suffix of ['', '-wal']) {
    fs.rmSync(to + suffix, { force: true });
    if (fs.existsSync(from + suffix)) fs.copyFileSync(from + suffix, to + suffix);
  }
}

/** A small seeded generator (mulberry32), so that random tests are reproducible. */
export class Random {
  private state: number;

  constructor(seed: number) {
    this.state = seed;
  }

  /** An integer in [0, bound). */
  below(bound: number): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 2 ** 32) * bound);
  }

  pick<T>(items: readonly T[]): T {
    return items[this.below(items.length)];
  }
}

/** Opens a database that is closed when the test ends. */
export function openDatabase(t: TestContext, file = temporaryDatabase(t)): Database {
  const db = new Database(file);
  t.after(() => db.close());
  return db;
}

export function run(db: Database, ...statements: string[]): void {
  for (const sql of statements) db.execute(sql);
}

export function rowsOf(db: Database, sql: string, options?: ExecuteOptions): Row[] {
  const result = db.execute(sql, options);
  if (result.kind !== 'rows') throw new Error(`not a query: ${sql}`);
  return result.rows;
}

/** The kind of plan chosen for a statement, such as 'POINT LOOKUP'. */
export function planOf(db: Database, sql: string): string {
  return String(rowsOf(db, `EXPLAIN ${sql}`)[0][0]).split(' on ')[0];
}

/** Runs `sql` and makes the nth page modification (from 0) fail. Returns false if there were fewer. */
export function failAtWrite(t: TestContext, db: Database, sql: string, nth: number): boolean {
  const original = Pager.prototype.writable;
  let calls = 0;
  const mock = t.mock.method(Pager.prototype, 'writable', function (this: Pager, pageNo: number) {
    if (calls++ === nth) throw new Error('injected failure');
    return original.call(this, pageNo);
  });
  try {
    db.execute(sql);
    return false;
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'injected failure') throw error;
    return true;
  } finally {
    mock.mock.restore();
  }
}
