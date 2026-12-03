import type { ColumnDefinition, CreateIndex, CreateTable, DropTable, Name, Statement } from './ast.ts';
import { SqlError } from './errors.ts';
import { tokenize, type Token } from './tokenizer.ts';

const DEFAULT_TEXT_SIZE = 255;

/** A recursive-descent parser: one method per grammar rule, one token of lookahead. */
class Parser {
  private readonly tokens: Token[];
  private index = 0;

  constructor(sql: string) {
    this.tokens = tokenize(sql);
  }

  // ---- Token helpers ----

  private get token(): Token {
    return this.tokens[this.index];
  }

  private fail(expected: string): never {
    const { kind, text, position } = this.token;
    const found = kind === 'end' ? 'end of input' : kind === 'string' ? 'a string' : `"${text}"`;
    throw new SqlError(`expected ${expected}, found ${found}`, position);
  }

  private is(text: string): boolean {
    const { kind } = this.token;
    return (kind === 'keyword' || kind === 'symbol') && this.token.text === text;
  }

  private accept(text: string): boolean {
    if (!this.is(text)) return false;
    this.index++;
    return true;
  }

  private expect(...texts: string[]): void {
    for (const text of texts) {
      if (!this.accept(text)) this.fail(/^[A-Z]/.test(text) ? text : `"${text}"`);
    }
  }

  private name(what: string): Name {
    const { kind, text, position } = this.token;
    if (kind !== 'identifier') this.fail(what);
    this.index++;
    return { name: text, position };
  }

  // ---- Statements ----

  parse(): Statement {
    const statement = this.statement();
    this.accept(';');
    if (this.token.kind !== 'end') this.fail('end of statement');
    return statement;
  }

  private statement(): Statement {
    if (this.accept('CREATE')) {
      if (this.accept('TABLE')) return this.createTable();
      if (this.accept('INDEX')) return this.createIndex();
      this.fail('TABLE or INDEX');
    }
    if (this.accept('DROP')) return this.dropTable();
    if (this.accept('BEGIN')) return { kind: 'begin' };
    if (this.accept('COMMIT')) return { kind: 'commit' };
    if (this.accept('ROLLBACK')) return { kind: 'rollback' };
    this.fail('a statement');
  }

  private createTable(): CreateTable {
    const table = this.name('a table name');
    const columns: ColumnDefinition[] = [];
    let primaryKey: Name | null = null;
    this.expect('(');
    do {
      const { position } = this.token;
      if (this.accept('PRIMARY')) {
        if (primaryKey !== null) throw new SqlError('a table can have only one primary key', position);
        this.expect('KEY', '(');
        primaryKey = this.name('a column name');
        this.expect(')');
      } else {
        columns.push(this.columnDefinition());
      }
    } while (this.accept(','));
    if (primaryKey === null && this.is(')')) throw new SqlError('missing PRIMARY KEY (column)', this.token.position);
    this.expect(')');
    return { kind: 'create-table', table, columns, primaryKey: primaryKey! };
  }

  private columnDefinition(): ColumnDefinition {
    const name = this.name('a column name');
    if (this.accept('INT')) return { ...name, type: 'INT', size: 0 };
    if (!this.accept('TEXT')) this.fail('INT or TEXT');
    let size = DEFAULT_TEXT_SIZE;
    if (this.accept('(')) {
      const { kind, text, position } = this.token;
      if (kind !== 'integer') this.fail('a length');
      size = Number(text);
      if (size < 1) throw new SqlError('TEXT length must be at least 1', position);
      this.index++;
      this.expect(')');
    }
    return { ...name, type: 'TEXT', size };
  }

  private createIndex(): CreateIndex {
    const index = this.name('an index name');
    this.expect('ON');
    const table = this.name('a table name');
    this.expect('(');
    const column = this.name('a column name');
    this.expect(')');
    return { kind: 'create-index', index, table, column };
  }

  private dropTable(): DropTable {
    this.expect('TABLE');
    return { kind: 'drop-table', table: this.name('a table name') };
  }
}

/** Parses exactly one statement, with an optional trailing semicolon. */
export function parse(sql: string): Statement {
  return new Parser(sql).parse();
}
