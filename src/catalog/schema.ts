import { INTERNAL_CAPACITY, NODE_HEADER_SIZE, leafCapacity } from '../btree/node.ts';

export const MAX_COLUMNS = 16;
export const MAX_NAME_BYTES = 64;
export const MAX_COLUMN_NAME_BYTES = 32;
/** The largest row that still leaves room for three rows on a leaf page. */
export const MAX_ROW_SIZE = 1354;

/** Limits of the trees below, for display. */
export const TREE_LIMITS: [name: string, value: number][] = [
  ['node header size', NODE_HEADER_SIZE],
  ['internal node capacity', INTERNAL_CAPACITY],
  ['index leaf capacity', leafCapacity(0)],
];

export interface Column {
  name: string;
  type: 'INT' | 'TEXT';
  /** Maximum length in bytes; 0 for INT. */
  size: number;
}

export interface TableDef {
  kind: 'table';
  id: number;
  name: string;
  root: number;
  columns: Column[];
  /** Position of the primary key in `columns`. */
  primaryKey: number;
}

export interface IndexDef {
  kind: 'index';
  id: number;
  name: string;
  root: number;
  tableId: number;
  /** Position of the indexed column in the table's `columns`. */
  column: number;
}

export type CatalogObject = TableDef | IndexDef;

/** Encoded size: INT is 4 bytes, TEXT(n) is a 4-byte length followed by n bytes. */
export function columnSize(column: Column): number {
  return 4 + column.size;
}

export function rowSize(columns: Column[]): number {
  return columns.reduce((total, column) => total + columnSize(column), 0);
}

export function rowsPerLeaf(table: TableDef): number {
  return leafCapacity(rowSize(table.columns));
}

export function sameName(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
