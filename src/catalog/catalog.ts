import { BTree } from '../btree/btree.ts';
import type { Pager } from '../storage/pager.ts';
import { CATALOG_ROW_SIZE, decodeCatalogRow, encodeCatalogRow } from './codec.ts';
import { IndexHandle, TableHandle } from './handles.ts';
import { rowSize, sameName, type CatalogObject, type Column } from './schema.ts';

/** All table and index definitions, stored in their own B+ tree and cached in memory. */
export class Catalog {
  private readonly pager: Pager;
  private readonly tree: BTree;
  private objects = new Map<number, TableHandle | IndexHandle>();

  constructor(pager: Pager) {
    this.pager = pager;
    if (pager.catalogRoot === 0) {
      pager.begin();
      pager.catalogRoot = BTree.create(pager);
      pager.commit();
    }
    this.tree = new BTree(pager, pager.catalogRoot, CATALOG_ROW_SIZE);
    this.reload();
  }

  /** Rebuilds the in-memory copy. Must be called after every rollback. */
  reload(): void {
    this.objects = new Map();
    for (const { key, value } of this.tree.scan()) this.register(decodeCatalogRow(Number(key), value));
  }

  private register(object: CatalogObject): void {
    if (object.kind === 'table') {
      this.objects.set(object.id, new TableHandle(object, new BTree(this.pager, object.root, rowSize(object.columns))));
      return;
    }
    // IDs only ever grow while a table exists, so it is registered before its indexes.
    const table = this.objects.get(object.tableId);
    if (!(table instanceof TableHandle)) {
      throw new Error(`database is corrupted: index ${object.name} has no table`);
    }
    const index = new IndexHandle(object, new BTree(this.pager, object.root, 0));
    this.objects.set(object.id, index);
    table.indexes.push(index);
  }

  private add(object: CatalogObject): void {
    this.tree.insert(BigInt(object.id), encodeCatalogRow(object));
    this.register(object);
  }

  private nextId(): number {
    return Math.max(0, ...this.objects.keys()) + 1;
  }

  /** Tables and indexes share one namespace. */
  find(name: string): TableHandle | IndexHandle | undefined {
    return [...this.objects.values()].find((handle) => sameName(handle.def.name, name));
  }

  tables(): TableHandle[] {
    return [...this.objects.values()].filter((handle) => handle instanceof TableHandle);
  }

  createTable(name: string, columns: Column[], primaryKey: number): void {
    const root = BTree.create(this.pager);
    this.add({ kind: 'table', id: this.nextId(), name, root, columns, primaryKey });
  }

  /** Creates an empty index; the caller adds entries for existing rows. */
  createIndex(name: string, table: TableHandle, column: number): IndexHandle {
    const root = BTree.create(this.pager);
    this.add({ kind: 'index', id: this.nextId(), name, root, tableId: table.def.id, column });
    return table.indexes[table.indexes.length - 1];
  }

  /** Removes a table and its indexes. Their pages are not reused. */
  dropTable(table: TableHandle): void {
    for (const { def } of [table, ...table.indexes]) {
      this.tree.delete(BigInt(def.id));
      this.objects.delete(def.id);
    }
  }
}
