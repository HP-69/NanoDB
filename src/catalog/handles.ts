import type { BTree } from '../btree/btree.ts';
import { dumpTree } from '../btree/inspect.ts';
import { columnKey, decodeInt, indexKey, primaryKeyOf, tableKey } from '../btree/keys.ts';
import type { IndexDef, TableDef } from './schema.ts';

const INT_MIN = -2147483648;
const INT_MAX = 2147483647;
const NO_VALUE = Buffer.alloc(0);

/** Access to one index. It finds candidates only: TEXT values with equal hashes look the same. */
export class IndexHandle {
  readonly def: IndexDef;
  private readonly tree: BTree;

  constructor(def: IndexDef, tree: BTree) {
    this.def = def;
    this.tree = tree;
  }

  add(value: number | string, pk: number): void {
    if (!this.tree.insert(indexKey(columnKey(value), pk), NO_VALUE)) {
      throw new Error(`database is corrupted: index ${this.def.name} already has an entry for key ${pk}`);
    }
  }

  remove(value: number | string, pk: number): void {
    if (!this.tree.delete(indexKey(columnKey(value), pk))) {
      throw new Error(`database is corrupted: index ${this.def.name} has no entry for key ${pk}`);
    }
  }

  /** Yields primary keys, in order, of the rows that may have this value. */
  *lookup(value: number | string): Generator<number> {
    const prefix = columnKey(value);
    for (const { key } of this.tree.scan(indexKey(prefix, INT_MIN), indexKey(prefix, INT_MAX))) {
      yield primaryKeyOf(key);
    }
  }

  dump(): string[] {
    return dumpTree(this.tree, (key) => `0x${(key >> 32n).toString(16).padStart(8, '0')}:${primaryKeyOf(key)}`);
  }
}

/** Access to one table's encoded rows by primary key. */
export class TableHandle {
  readonly def: TableDef;
  readonly indexes: IndexHandle[] = [];
  private readonly tree: BTree;

  constructor(def: TableDef, tree: BTree) {
    this.def = def;
    this.tree = tree;
  }

  /** The returned buffer is valid only until the table changes. */
  get(pk: number): Buffer | null {
    return this.tree.get(tableKey(pk));
  }

  /** Returns false if the primary key already exists. */
  insert(pk: number, row: Buffer): boolean {
    return this.tree.insert(tableKey(pk), row);
  }

  update(pk: number, row: Buffer): boolean {
    return this.tree.update(tableKey(pk), row);
  }

  delete(pk: number): boolean {
    return this.tree.delete(tableKey(pk));
  }

  /** Yields rows with lo <= pk <= hi. Bounds may lie outside the INT range. */
  *scan(lo = INT_MIN, hi = INT_MAX): Generator<Buffer> {
    lo = Math.max(lo, INT_MIN);
    hi = Math.min(hi, INT_MAX);
    if (lo > hi) return;
    for (const { value } of this.tree.scan(tableKey(lo), tableKey(hi))) yield value;
  }

  dump(): string[] {
    return dumpTree(this.tree, (key) => String(decodeInt(Number(key))));
  }
}
