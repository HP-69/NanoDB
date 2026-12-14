import { Catalog } from '../catalog/catalog.ts';
import { CATALOG_ROW_SIZE } from '../catalog/codec.ts';
import { MAX_COLUMNS, MAX_ROW_SIZE, TREE_LIMITS, rowSize, rowsPerLeaf } from '../catalog/schema.ts';
import { TableHandle } from '../catalog/handles.ts';
import { parse } from '../sql/parser.ts';
import { createIndexToSql, createTableToSql } from '../sql/printer.ts';
import { CHECKPOINT_THRESHOLD, PAGE_SIZE, Pager } from '../storage/pager.ts';
import { Executor, type ExecuteOptions, type Result } from './executor.ts';

/** An open database: the one entry point for everything above the executor. */
export class Database {
  private readonly pager: Pager;
  private readonly catalog: Catalog;
  private readonly executor: Executor;

  /** Opens the file, creating it if needed and recovering from a crash if there was one. */
  constructor(path: string) {
    this.pager = new Pager(path);
    try {
      this.catalog = new Catalog(this.pager);
    } catch (error) {
      this.pager.close();
      throw error;
    }
    this.executor = new Executor(this.pager, this.catalog);
  }

  /** Runs one SQL statement. */
  execute(sql: string, options?: ExecuteOptions): Result {
    return this.executor.execute(parse(sql), options);
  }

  get inTransaction(): boolean {
    return this.pager.inTransaction;
  }

  tableNames(): string[] {
    return this.catalog.tables().map((table) => table.def.name).sort();
  }

  private table(name: string): TableHandle {
    const handle = this.catalog.find(name);
    if (!(handle instanceof TableHandle)) throw new Error(`no such table: ${name}`);
    return handle;
  }

  /** The statements that would recreate one table, or all of them, without their rows. */
  schema(tableName?: string): string[] {
    const tables = tableName === undefined ? this.catalog.tables() : [this.table(tableName)];
    return tables.flatMap(({ def, indexes }) => [
      `${createTableToSql(def.name, def.columns, def.columns[def.primaryKey].name)};`,
      ...indexes.map((index) => `${createIndexToSql(index.def.name, def.name, def.columns[index.def.column].name)};`),
    ]);
  }

  /** Describes the pages of a table's tree and of its indexes' trees. */
  describeTrees(tableName: string): string[] {
    const table = this.table(tableName);
    return [
      `table ${table.def.name} (${rowSize(table.def.columns)}-byte rows, ${rowsPerLeaf(table.def)} per leaf)`,
      ...table.dump(),
      ...table.indexes.flatMap((index) => [`index ${index.def.name} (value:key)`, ...index.dump()]),
    ];
  }

  constants(): [name: string, value: number][] {
    return [
      ['page size', PAGE_SIZE],
      ...TREE_LIMITS,
      ['catalog row size', CATALOG_ROW_SIZE],
      ['maximum row size', MAX_ROW_SIZE],
      ['maximum columns', MAX_COLUMNS],
      ['checkpoint threshold (pages)', CHECKPOINT_THRESHOLD],
      ['pages in this database', this.pager.pageCount],
    ];
  }

  close(): void {
    this.pager.close();
  }
}
