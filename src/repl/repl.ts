import readline from 'node:readline';
import type { Database } from '../exec/database.ts';
import { runMetaCommand } from './meta.ts';
import { formatTable } from './table.ts';

/** Runs one line of input and returns what to print. Problems are reported, never thrown. */
export function runLine(db: Database, line: string): string {
  try {
    if (line.trim() === '') return '';
    if (line.trimStart().startsWith('.')) return runMetaCommand(db, line);
    const result = db.execute(line);
    return result.kind === 'rows' ? formatTable(result.columns, result.rows) : result.message;
  } catch (error) {
    return `Error: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Reads lines until `.exit` or the end of input. Closing the database is up to the caller. */
export function startRepl(
  db: Database,
  input: NodeJS.ReadableStream,
  output: NodeJS.WritableStream,
  options: { interactive: boolean },
): Promise<void> {
  return new Promise((resolve) => {
    const lines = readline.createInterface({ input, output: options.interactive ? output : undefined });
    const prompt = () => {
      if (!options.interactive) return;
      // The star is a reminder that changes are not saved yet.
      lines.setPrompt(db.inTransaction ? 'nanodb*> ' : 'nanodb> ');
      lines.prompt();
    };

    let exiting = false;
    lines.on('line', (line) => {
      // Lines that are already buffered still arrive after close().
      if (exiting) return;
      if (/^\s*\.exit\s*$/i.test(line)) {
        exiting = true;
        lines.close();
        return;
      }
      const text = runLine(db, line);
      if (text !== '') output.write(`${text}\n`);
      prompt();
    });
    lines.on('close', () => resolve());

    if (options.interactive) output.write('NanoDB - type .help for help\n');
    prompt();
  });
}
