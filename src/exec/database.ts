import { Catalog } from '../catalog/catalog.ts';
import { parse } from '../sql/parser.ts';
import { Pager } from '../storage/pager.ts';
import { Executor, type Result } from './executor.ts';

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
  execute(sql: string): Result {
    return this.executor.execute(parse(sql));
  }

  close(): void {
    this.pager.close();
  }
}
