import {
  MAX_COLUMN_NAME_BYTES, MAX_NAME_BYTES, type CatalogObject, type Column,
} from './schema.ts';

export const CATALOG_ROW_SIZE = 704;

const KIND_TABLE = 1;
const KIND_INDEX = 2;
const TYPE_INT = 1;
const TYPE_TEXT = 2;

// Common to both kinds: kind (1), name length (1), name (64), root page (4).
const NAME_AT = 1;
const ROOT_AT = NAME_AT + 1 + MAX_NAME_BYTES;
// Tables: column count (1), primary key position (1), then the columns.
const COLUMN_COUNT_AT = ROOT_AT + 4;
const PRIMARY_KEY_AT = COLUMN_COUNT_AT + 1;
const COLUMNS_AT = PRIMARY_KEY_AT + 1;
// Each column: name length (1), name (32), type (1), TEXT size (4).
const COLUMN_BYTES = 1 + MAX_COLUMN_NAME_BYTES + 1 + 4;
// Indexes: owning table ID (4), column position (1).
const TABLE_ID_AT = ROOT_AT + 4;
const INDEXED_COLUMN_AT = TABLE_ID_AT + 4;

function writeName(row: Buffer, name: string, at: number): void {
  row[at] = row.write(name, at + 1, 'utf8');
}

function readName(row: Buffer, at: number): string {
  return row.toString('utf8', at + 1, at + 1 + row[at]);
}

export function encodeCatalogRow(object: CatalogObject): Buffer {
  const row = Buffer.alloc(CATALOG_ROW_SIZE);
  row[0] = object.kind === 'table' ? KIND_TABLE : KIND_INDEX;
  writeName(row, object.name, NAME_AT);
  row.writeUInt32BE(object.root, ROOT_AT);
  if (object.kind === 'index') {
    row.writeUInt32BE(object.tableId, TABLE_ID_AT);
    row[INDEXED_COLUMN_AT] = object.column;
    return row;
  }
  row[COLUMN_COUNT_AT] = object.columns.length;
  row[PRIMARY_KEY_AT] = object.primaryKey;
  object.columns.forEach((column, i) => {
    const at = COLUMNS_AT + i * COLUMN_BYTES;
    writeName(row, column.name, at);
    row[at + 33] = column.type === 'INT' ? TYPE_INT : TYPE_TEXT;
    row.writeUInt32BE(column.size, at + 34);
  });
  return row;
}

export function decodeCatalogRow(id: number, row: Buffer): CatalogObject {
  const name = readName(row, NAME_AT);
  const root = row.readUInt32BE(ROOT_AT);
  if (row[0] === KIND_INDEX) {
    return { kind: 'index', id, name, root, tableId: row.readUInt32BE(TABLE_ID_AT), column: row[INDEXED_COLUMN_AT] };
  }
  if (row[0] !== KIND_TABLE) throw new Error(`database is corrupted: catalog entry ${id} has unknown kind ${row[0]}`);
  const columns = Array.from({ length: row[COLUMN_COUNT_AT] }, (_, i): Column => {
    const at = COLUMNS_AT + i * COLUMN_BYTES;
    return {
      name: readName(row, at),
      type: row[at + 33] === TYPE_INT ? 'INT' : 'TEXT',
      size: row.readUInt32BE(at + 34),
    };
  });
  return { kind: 'table', id, name, root, columns, primaryKey: row[PRIMARY_KEY_AT] };
}
