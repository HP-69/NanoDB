import type { Database } from '../exec/database.ts';

const HELP = `\
Statements (one per line):
  CREATE TABLE name (col INT | TEXT[(n)], ..., PRIMARY KEY (col))
  CREATE INDEX name ON table (col)
  DROP TABLE name
  INSERT INTO table [(col, ...)] VALUES (val, ...)
  SELECT * | col, ... FROM table [WHERE cond]
  UPDATE table SET col = val, ... [WHERE cond]
  DELETE FROM table [WHERE cond]
  EXPLAIN SELECT ... | UPDATE ... | DELETE ...
  BEGIN, COMMIT, ROLLBACK

Meta commands:
  .tables            List tables
  .schema [table]    Show CREATE statements
  .btree <table>     Show the pages of a table and its indexes
  .constants         Show storage limits
  .help              Show this message
  .exit              Save and quit`;

/** Runs a meta command and returns its output. `.exit` is handled by the REPL itself. */
export function runMetaCommand(db: Database, line: string): string {
  const [command, ...args] = line.trim().split(/\s+/);
  const takes = (min: number, max: number, usage: string) => {
    if (args.length < min || args.length > max) throw new Error(`usage: ${usage}`);
  };
  switch (command.toLowerCase()) {
    case '.tables':
      takes(0, 0, '.tables');
      return db.tableNames().join('\n') || 'No tables';
    case '.schema':
      takes(0, 1, '.schema [table]');
      return db.schema(args[0]).join('\n') || 'No tables';
    case '.btree':
      takes(1, 1, '.btree <table>');
      return db.describeTrees(args[0]).join('\n');
    case '.constants':
      takes(0, 0, '.constants');
      return db.constants().map(([name, value]) => `${name}: ${value}`).join('\n');
    case '.help':
      return HELP;
    default:
      throw new Error(`unknown command ${command}; try .help`);
  }
}
