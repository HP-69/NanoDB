import type { Catalog } from '../catalog/catalog.ts';
import type { TableHandle } from '../catalog/handles.ts';
import type { CreateIndex, Delete, Explain, Insert, Select, Statement, Update } from '../sql/ast.ts';
import type { Pager } from '../storage/pager.ts';
import { evaluate } from './condition.ts';
import { describePlan, planQuery, type Plan } from './planner.ts';
import { decodeRow, encodeRow, type Row, type Value } from './row.ts';
import {
  checkCreateIndex, checkCreateTable, checkDelete, checkDropTable, checkInsert, checkSelect, checkUpdate,
  type BoundQuery,
} from './typecheck.ts';

export type Result =
  | { kind: 'rows'; columns: { name: string; type: 'INT' | 'TEXT' }[]; rows: Value[][] }
  /** `count` is the number of rows changed; null for statements that do not change rows. */
  | { kind: 'done'; message: string; count: number | null };

export interface ExecuteOptions {
  /** Ignore the planner, to compare its results with those of a plain scan. */
  forceFullScan?: boolean;
}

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

  execute(statement: Statement, options: ExecuteOptions = {}): Result {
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
      case 'select':
        return this.select(statement, options);
      case 'explain':
        return this.explain(statement);
      default:
        return this.atomically(() => this.write(statement, options));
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

  // ---- Reading ----

  private *candidates(table: TableHandle, plan: Plan): Generator<Row> {
    const { columns } = table.def;
    switch (plan.kind) {
      case 'point': {
        const data = table.get(plan.pk);
        if (data !== null) yield decodeRow(columns, data);
        return;
      }
      case 'index':
        for (const pk of plan.index.lookup(plan.value)) {
          const data = table.get(pk);
          if (data === null) {
            throw new Error(`database is corrupted: index ${plan.index.def.name} refers to missing row ${pk}`);
          }
          yield decodeRow(columns, data);
        }
        return;
      case 'range':
      case 'full': {
        const { lo, hi } = plan.kind === 'range' ? plan : {};
        for (const data of table.scan(lo, hi)) yield decodeRow(columns, data);
      }
    }
  }

  /** Reads all matching rows up front, so that callers may then modify the table. */
  private matchingRows({ table, where }: BoundQuery, options: ExecuteOptions): Row[] {
    const plan: Plan = options.forceFullScan ? { kind: 'full' } : planQuery(table, where);
    const rows: Row[] = [];
    for (const row of this.candidates(table, plan)) {
      if (where === null || evaluate(where, row)) rows.push(row);
    }
    return rows;
  }

  private select(statement: Select, options: ExecuteOptions): Result {
    const query = checkSelect(this.catalog, statement);
    const columns = query.columns.map((index) => {
      const { name, type } = query.table.def.columns[index];
      return { name, type };
    });
    const rows = this.matchingRows(query, options).map((row) => query.columns.map((index) => row[index]));
    return { kind: 'rows', columns, rows };
  }

  private explain({ statement }: Explain): Result {
    const { table, where } =
      statement.kind === 'select' ? checkSelect(this.catalog, statement)
      : statement.kind === 'update' ? checkUpdate(this.catalog, statement)
      : checkDelete(this.catalog, statement);
    const description = describePlan(table, planQuery(table, where));
    return { kind: 'rows', columns: [{ name: 'plan', type: 'TEXT' }], rows: [[description]] };
  }

  // ---- Writing ----

  private write(
    statement: Exclude<Statement, Select | Explain | { kind: 'begin' | 'commit' | 'rollback' }>,
    options: ExecuteOptions,
  ): Result {
    switch (statement.kind) {
      case 'insert': return this.insert(statement);
      case 'update': return this.update(statement, options);
      case 'delete': return this.delete(statement, options);
      case 'create-index': return this.createIndex(statement);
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
    }
  }

  private insert(statement: Insert): Result {
    const { table, row } = checkInsert(this.catalog, statement);
    const { name, columns, primaryKey } = table.def;
    const pk = row[primaryKey] as number;
    if (!table.insert(pk, encodeRow(columns, row))) {
      throw new Error(`duplicate primary key: ${name}.${columns[primaryKey].name} = ${pk}`);
    }
    for (const index of table.indexes) index.add(row[index.def.column], pk);
    return done('1 row inserted', 1);
  }

  private update(statement: Update, options: ExecuteOptions): Result {
    const query = checkUpdate(this.catalog, statement);
    const { table, assignments } = query;
    const { columns, primaryKey } = table.def;
    const rows = this.matchingRows(query, options);
    for (const before of rows) {
      const pk = before[primaryKey] as number;
      const after = [...before];
      for (const { index, value } of assignments) after[index] = value;
      table.update(pk, encodeRow(columns, after));
      for (const index of table.indexes) {
        const { column } = index.def;
        if (before[column] === after[column]) continue;
        index.remove(before[column], pk);
        index.add(after[column], pk);
      }
    }
    return done(`${rows.length} ${rows.length === 1 ? 'row' : 'rows'} updated`, rows.length);
  }

  private delete(statement: Delete, options: ExecuteOptions): Result {
    const query = checkDelete(this.catalog, statement);
    const { table } = query;
    const rows = this.matchingRows(query, options);
    for (const row of rows) {
      const pk = row[table.def.primaryKey] as number;
      table.delete(pk);
      for (const index of table.indexes) index.remove(row[index.def.column], pk);
    }
    return done(`${rows.length} ${rows.length === 1 ? 'row' : 'rows'} deleted`, rows.length);
  }

  private createIndex(statement: CreateIndex): Result {
    const { name, table, column } = checkCreateIndex(this.catalog, statement);
    const { columns, primaryKey } = table.def;
    const index = this.catalog.createIndex(name, table, column);
    for (const data of table.scan()) {
      const row = decodeRow(columns, data);
      index.add(row[column], row[primaryKey] as number);
    }
    return done(`Index ${name} created`);
  }
}
