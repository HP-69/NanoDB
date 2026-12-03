import type {
  ColumnDefinition, ComparisonOperator, Condition, CreateIndex, CreateTable, Delete, DropTable, Explain, Insert,
  Literal, Name, Operand, Select, Statement, Update,
} from './ast.ts';
import { SqlError } from './errors.ts';
import { tokenize, type Token } from './tokenizer.ts';

const DEFAULT_TEXT_SIZE = 255;
const COMPARISONS = ['=', '!=', '<', '<=', '>', '>='];
/** Limits recursion, so that hostile input gets an error instead of a stack overflow. */
const MAX_NESTING = 200;

/** A recursive-descent parser: one method per grammar rule, one token of lookahead. */
class Parser {
  private readonly tokens: Token[];
  private index = 0;
  private nesting = 0;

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

  private commaSeparated<T>(parseItem: () => T): T[] {
    const items = [parseItem()];
    while (this.accept(',')) items.push(parseItem());
    return items;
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
    if (this.accept('INSERT')) return this.insert();
    if (this.accept('EXPLAIN')) return this.explain();
    if (this.accept('BEGIN')) return { kind: 'begin' };
    if (this.accept('COMMIT')) return { kind: 'commit' };
    if (this.accept('ROLLBACK')) return { kind: 'rollback' };
    return this.query() ?? this.fail('a statement');
  }

  private query(): Select | Update | Delete | null {
    if (this.accept('SELECT')) return this.select();
    if (this.accept('UPDATE')) return this.update();
    if (this.accept('DELETE')) return this.delete();
    return null;
  }

  private explain(): Explain {
    return { kind: 'explain', statement: this.query() ?? this.fail('SELECT, UPDATE or DELETE') };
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

  private insert(): Insert {
    this.expect('INTO');
    const table = this.name('a table name');
    let columns: Name[] | null = null;
    if (this.accept('(')) {
      columns = this.commaSeparated(() => this.name('a column name'));
      this.expect(')');
    }
    this.expect('VALUES', '(');
    const values = this.commaSeparated(() => this.literal());
    this.expect(')');
    return { kind: 'insert', table, columns, values };
  }

  private select(): Select {
    const columns = this.accept('*') ? null : this.commaSeparated(() => this.name('a column name or "*"'));
    this.expect('FROM');
    return { kind: 'select', table: this.name('a table name'), columns, where: this.where() };
  }

  private update(): Update {
    const table = this.name('a table name');
    this.expect('SET');
    const assignments = this.commaSeparated(() => {
      const column = this.name('a column name');
      this.expect('=');
      return { column, value: this.literal() };
    });
    return { kind: 'update', table, assignments, where: this.where() };
  }

  private delete(): Delete {
    this.expect('FROM');
    return { kind: 'delete', table: this.name('a table name'), where: this.where() };
  }

  // ---- Conditions, loosest binding first ----

  private where(): Condition | null {
    return this.accept('WHERE') ? this.or() : null;
  }

  private or(): Condition {
    const operands = [this.and()];
    while (this.accept('OR')) operands.push(this.and());
    return operands.length === 1 ? operands[0] : { kind: 'or', operands };
  }

  private and(): Condition {
    const operands = [this.not()];
    while (this.accept('AND')) operands.push(this.not());
    return operands.length === 1 ? operands[0] : { kind: 'and', operands };
  }

  private not(): Condition {
    const { position } = this.token;
    if (++this.nesting > MAX_NESTING) throw new SqlError('condition is nested too deeply', position);
    let condition: Condition;
    if (this.accept('NOT')) {
      condition = { kind: 'not', operand: this.not() };
    } else if (this.accept('(')) {
      condition = this.or();
      this.expect(')');
    } else {
      condition = this.comparison();
    }
    this.nesting--;
    return condition;
  }

  private comparison(): Condition {
    const left = this.operand();
    const { kind, text, position } = this.token;
    if (kind !== 'symbol' || !COMPARISONS.includes(text)) this.fail('a comparison operator');
    this.index++;
    return { kind: 'comparison', operator: text as ComparisonOperator, left, right: this.operand(), position };
  }

  private operand(): Operand {
    if (this.token.kind === 'identifier') return { kind: 'column', ...this.name('a column name') };
    return this.literal('a column name or value');
  }

  private literal(expected = 'a value'): Literal {
    const { position } = this.token;
    const negative = this.accept('-');
    const { kind, text } = this.token;
    if (kind === 'string' && !negative) {
      this.index++;
      return { kind: 'literal', value: text, position };
    }
    if (kind !== 'integer') this.fail(negative ? 'a number' : expected);
    this.index++;
    const value = negative ? 0 - Number(text) : Number(text);
    if (value < -2147483648 || value > 2147483647) throw new SqlError('integer is out of the INT range', position);
    return { kind: 'literal', value, position };
  }
}

/** Parses exactly one statement, with an optional trailing semicolon. */
export function parse(sql: string): Statement {
  return new Parser(sql).parse();
}
