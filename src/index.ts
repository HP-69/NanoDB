#!/usr/bin/env node
import { Database } from './exec/database.ts';
import { startRepl } from './repl/repl.ts';

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.length > 1 || args[0]?.startsWith('-')) {
    console.error('usage: nanodb [name]    (opens name.db; the default is nanodb.db)');
    process.exitCode = 2;
    return;
  }
  const name = args[0] ?? 'nanodb';
  const db = new Database(name.endsWith('.db') ? name : `${name}.db`);
  try {
    await startRepl(db, process.stdin, process.stdout, { interactive: process.stdin.isTTY === true });
  } finally {
    db.close();
  }
}

main().catch((error: unknown) => {
  console.error(`Error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
