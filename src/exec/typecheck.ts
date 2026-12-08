import type { Catalog } from '../catalog/catalog.ts';
import { TableHandle } from '../catalog/handles.ts';
import {
  MAX_COLUMNS, MAX_COLUMN_NAME_BYTES, MAX_NAME_BYTES, MAX_ROW_SIZE, rowSize, sameName, type Column,
} from '../catalog/schema.ts';
import type { CreateIndex, CreateTable, DropTable, Name } from '../sql/ast.ts';
import { SqlError } from '../sql/errors.ts';

/**
 * Resolves names and checks types, so that a bad statement is rejected with a
 * position before anything is modified.
 */

function findTable(catalog: Catalog, { name, position }: Name): TableHandle {
  const found = catalog.find(name);
  if (found instanceof TableHandle) return found;
  throw new SqlError(found === undefined ? `no such table: ${name}` : `${name} is an index, not a table`, position);
}

function findColumn(table: TableHandle, { name, position }: Name): number {
  const index = table.def.columns.findIndex((column) => sameName(column.name, name));
  if (index === -1) throw new SqlError(`no such column: ${table.def.name}.${name}`, position);
  return index;
}

function checkNewName(catalog: Catalog, { name, position }: Name): void {
  if (Buffer.byteLength(name) > MAX_NAME_BYTES) {
    throw new SqlError(`name is longer than ${MAX_NAME_BYTES} bytes`, position);
  }
  const existing = catalog.find(name);
  if (existing !== undefined) throw new SqlError(`${existing.def.kind} ${existing.def.name} already exists`, position);
}

function checkUnique(names: Name[]): void {
  const seen = new Set<string>();
  for (const { name, position } of names) {
    if (seen.has(name.toLowerCase())) throw new SqlError(`duplicate column: ${name}`, position);
    seen.add(name.toLowerCase());
  }
}

export function checkCreateTable(
  catalog: Catalog,
  statement: CreateTable,
): { name: string; columns: Column[]; primaryKey: number } {
  checkNewName(catalog, statement.table);
  checkUnique(statement.columns);
  for (const { name, position } of statement.columns) {
    if (Buffer.byteLength(name) > MAX_COLUMN_NAME_BYTES) {
      throw new SqlError(`column name is longer than ${MAX_COLUMN_NAME_BYTES} bytes`, position);
    }
  }
  if (statement.columns.length > MAX_COLUMNS) {
    throw new SqlError(`a table can have at most ${MAX_COLUMNS} columns`, statement.columns[MAX_COLUMNS].position);
  }
  const columns = statement.columns.map(({ name, type, size }): Column => ({ name, type, size }));
  if (rowSize(columns) > MAX_ROW_SIZE) {
    throw new SqlError(`rows would be ${rowSize(columns)} bytes; the maximum is ${MAX_ROW_SIZE}`, statement.table.position);
  }
  const { name, position } = statement.primaryKey;
  const primaryKey = columns.findIndex((column) => sameName(column.name, name));
  if (primaryKey === -1) throw new SqlError(`no such column: ${name}`, position);
  if (columns[primaryKey].type !== 'INT') throw new SqlError('the primary key must be an INT column', position);
  return { name: statement.table.name, columns, primaryKey };
}

export function checkCreateIndex(
  catalog: Catalog,
  statement: CreateIndex,
): { name: string; table: TableHandle; column: number } {
  checkNewName(catalog, statement.index);
  const table = findTable(catalog, statement.table);
  const column = findColumn(table, statement.column);
  if (column === table.def.primaryKey) {
    throw new SqlError('the primary key does not need an index', statement.column.position);
  }
  return { name: statement.index.name, table, column };
}

export function checkDropTable(catalog: Catalog, statement: DropTable): TableHandle {
  return findTable(catalog, statement.table);
}
