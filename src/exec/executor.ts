import type { Catalog } from '../catalog/catalog.ts';
import type { Statement } from '../sql/ast.ts';
import type { Pager } from '../storage/pager.ts';
import { type Value } from './row.ts';
import { checkCreateTable, checkDropTable } from './typecheck.ts';

export type Result =
  | { kind: 'rows'; columns: { name: string; type: 'INT' | 'TEXT' }[]; rows: Value[][] }
  /** `count` is the number of rows changed; null for statements that do not change rows. */
  | { kind: 'done'; message: string; count: number | null };

function done(message: string, count: number | null = null): Result {
  return { kind: 'done', message, count };
}

export class Executor {
  private readonly pager: Pager;
  private readonly catalog: Catalog;

  constructor(pager: Pager, catalog: Catalog) {
    this.pager = pager;
    this.catalog = catalog;
  }

  execute(statement: Statement): Result {
    switch (statement.kind) {
      case 'begin':
        this.pager.begin();
        return done('Transaction started');
      case 'commit':
        this.commit();
        return done('Transaction committed');
      case 'rollback':
        this.rollback();
        return done('Transaction rolled back');
      default:
        return this.atomically(() => this.write(statement));
    }
  }

  // ---- Transactions ----

  private commit(): void {
    if (!this.pager.inTransaction) throw new Error('no transaction is active');
    try {
      this.pager.commit();
    } catch (error) {
      this.rollback();
      throw error;
    }
  }

  private rollback(): void {
    this.pager.rollback();
    this.catalog.reload();
  }

  /**
   * Runs a statement so that it takes effect completely or not at all. Outside a
   * transaction it gets its own; inside one, a failure undoes only the statement.
   */
  private atomically(run: () => Result): Result {
    if (!this.pager.inTransaction) {
      this.pager.begin();
      let result: Result;
      try {
        result = run();
      } catch (error) {
        this.rollback();
        throw error;
      }
      this.commit();
      return result;
    }

    this.pager.beginStatement();
    try {
      const result = run();
      this.pager.endStatement();
      return result;
    } catch (error) {
      this.pager.rollbackStatement();
      this.catalog.reload();
      throw error;
    }
  }

  // ---- Writing ----

  private write(statement: Statement): Result {
    switch (statement.kind) {
      case 'create-table': {
        const { name, columns, primaryKey } = checkCreateTable(this.catalog, statement);
        this.catalog.createTable(name, columns, primaryKey);
        return done(`Table ${name} created`);
      }
      case 'drop-table': {
        const table = checkDropTable(this.catalog, statement);
        this.catalog.dropTable(table);
        return done(`Table ${table.def.name} dropped`);
      }
      default:
        throw new Error(`${statement.kind} is not supported yet`);
    }
  }
}
