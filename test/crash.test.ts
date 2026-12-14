import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { test } from 'node:test';
import { Database } from '../src/exec/database.ts';
import { crashCopy, openDatabase, rowsOf, run, temporaryDatabase, withoutFsync } from './helpers.ts';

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

test('a crash at any write of a checkpoint is repaired', (t) => {
  withoutFsync(t);
  const path = temporaryDatabase(t);
  const crashed = `${path}.crashed.db`;
  const db = new Database(path);
  run(db, 'CREATE TABLE t (id INT, s TEXT, PRIMARY KEY (id))', 'CREATE INDEX t_s ON t (s)', 'BEGIN');
  for (let i = 0; i < 100; i++) run(db, `INSERT INTO t VALUES (${i}, 'row ${i}')`);
  run(db, 'COMMIT');
  const expected = rowsOf(db, 'SELECT * FROM t');

  // Snapshot the files whenever a page is half written.
  const realWrite = fs.writeSync;
  let crashes = 0;
  let recovering = false;
  t.mock.method(fs, 'writeSync', (fd: number, data: Buffer, offset: number, length: number, position: number) => {
    if (recovering) return realWrite(fd, data, offset, length, position);
    const written = realWrite(fd, data, offset, Math.ceil(length / 2), position);
    recovering = true;
    crashCopy(path, crashed);
    const recovered = new Database(crashed);
    assert.deepEqual(rowsOf(recovered, 'SELECT * FROM t'), expected);
    assert.deepEqual(rowsOf(recovered, "SELECT id FROM t WHERE s = 'row 42'"), [[42]]);
    recovered.close();
    recovering = false;
    crashes++;
    return written;
  });
  db.close();
  assert.ok(crashes > 10);
});

test('the log is synced before a commit returns, and the file before the log is cut', (t) => {
  const path = temporaryDatabase(t);
  const db = new Database(path);
  const events: string[] = [];
  const names = new Map<number, string>();
  const nameOf = (fd: number) => {
    const { ino } = fs.fstatSync(fd);
    if (!names.has(ino)) names.set(ino, fs.statSync(path).ino === ino ? 'db' : 'wal');
    return names.get(ino);
  };
  const { writeSync, fsyncSync, ftruncateSync } = fs;
  t.mock.method(fs, 'writeSync', (...args: Parameters<typeof writeSync>) => {
    events.push(`write ${nameOf(args[0])}`);
    return writeSync(...args);
  });
  t.mock.method(fs, 'fsyncSync', (fd: number) => { events.push(`sync ${nameOf(fd)}`); fsyncSync(fd); });
  t.mock.method(fs, 'ftruncateSync', (fd: number, size: number) => { events.push(`cut ${nameOf(fd)}`); ftruncateSync(fd, size); });

  run(db, CREATE);
  assert.deepEqual(events, ['write wal', 'sync wal']);
  events.length = 0;
  db.close();
  assert.deepEqual(events.filter((event, i) => event !== events[i - 1]), ['write db', 'sync db', 'cut wal', 'sync wal']);
});

test('every acknowledged commit survives kill -9', async (t) => {
  const path = temporaryDatabase(t);
  const script = `
    import { Database } from ${JSON.stringify(new URL('../src/exec/database.js', import.meta.url).href)};
    import fs from 'node:fs';
    const db = new Database(process.argv[1]);
    db.execute('CREATE TABLE t (id INT, a INT, PRIMARY KEY (id))');
    db.execute('CREATE INDEX t_a ON t (a)');
    for (let i = 0; ; i++) {
      db.execute('INSERT INTO t VALUES (' + i + ', ' + (i % 5) + ')');
      fs.writeSync(1, i + '\\n');
    }`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, path], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
    if (output.split('\n').length > 50) child.kill('SIGKILL');
  });
  await once(child, 'close');

  const acknowledged = output.split('\n').length - 1;
  assert.ok(acknowledged >= 50);
  const db = openDatabase(t, path);
  const ids = rowsOf(db, 'SELECT id FROM t').flat();
  // One more may have been committed without the chance to say so.
  assert.ok(ids.length === acknowledged || ids.length === acknowledged + 1);
  assert.deepEqual(ids, ids.map((_, i) => i));
  assert.deepEqual(rowsOf(db, 'SELECT id FROM t WHERE a = 3').flat(), ids.filter((id) => Number(id) % 5 === 3));
});
