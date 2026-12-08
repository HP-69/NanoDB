import type { Catalog } from '../catalog/catalog.ts';
import { TableHandle } from '../catalog/handles.ts';
import {
  MAX_COLUMNS, MAX_COLUMN_NAME_BYTES, MAX_NAME_BYTES, MAX_ROW_SIZE, rowSize, sameName, type Column,
} from '../catalog/schema.ts';
import type {
  Condition, CreateIndex, CreateTable, Delete, DropTable, Insert, Literal, Name, Operand, Select, Update,
} from '../sql/ast.ts';
import { SqlError } from '../sql/errors.ts';
import type { BoundCondition, BoundOperand } from './condition.ts';
import type { Row, Value } from './row.ts';

/**
 * Resolves names and checks types, so that a bad statement is rejected with a
 * position before anything is modified.
 */

export interface BoundQuery {
  table: TableHandle;
  where: BoundCondition | null;
}

export interface BoundSelect extends BoundQuery {
  /** Row positions of the selected columns. */
  columns: number[];
}

export interface BoundUpdate extends BoundQuery {
  assignments: { index: number; value: Value }[];
}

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

function checkAssignable(column: Column, { value, position }: Literal): Value {
  const type = typeof value === 'number' ? 'INT' : 'TEXT';
  if (type !== column.type) throw new SqlError(`column ${column.name} is ${column.type}, but the value is ${type}`, position);
  if (typeof value === 'string' && Buffer.byteLength(value) > column.size) {
    throw new SqlError(`value is too long for ${column.name} TEXT(${column.size}): ${Buffer.byteLength(value)} bytes`, position);
  }
  return value;
}

function bindCondition(table: TableHandle, condition: Condition): BoundCondition {
  if (condition.kind === 'not') return { kind: 'not', operand: bindCondition(table, condition.operand) };
  if (condition.kind !== 'comparison') {
    return { kind: condition.kind, operands: condition.operands.map((operand) => bindCondition(table, operand)) };
  }
  const bind = (operand: Operand): { bound: BoundOperand; type: string } => {
    if (operand.kind === 'literal') {
      return { bound: { kind: 'literal', value: operand.value }, type: typeof operand.value === 'number' ? 'INT' : 'TEXT' };
    }
    const index = findColumn(table, operand);
    return { bound: { kind: 'column', index }, type: table.def.columns[index].type };
  };
  const left = bind(condition.left);
  const right = bind(condition.right);
  if (left.type !== right.type) {
    throw new SqlError(`cannot compare ${left.type} with ${right.type}`, condition.position);
  }
  return { kind: 'comparison', operator: condition.operator, left: left.bound, right: right.bound };
}

function bindQuery(catalog: Catalog, statement: { table: Name; where: Condition | null }): BoundQuery {
  const table = findTable(catalog, statement.table);
  return { table, where: statement.where === null ? null : bindCondition(table, statement.where) };
}

export function checkSelect(catalog: Catalog, statement: Select): BoundSelect {
  const query = bindQuery(catalog, statement);
  const columns = statement.columns?.map((name) => findColumn(query.table, name));
  return { ...query, columns: columns ?? query.table.def.columns.map((_, i) => i) };
}

export function checkUpdate(catalog: Catalog, statement: Update): BoundUpdate {
  const query = bindQuery(catalog, statement);
  const { columns, primaryKey } = query.table.def;
  checkUnique(statement.assignments.map(({ column }) => column));
  const assignments = statement.assignments.map(({ column, value }) => {
    const index = findColumn(query.table, column);
    if (index === primaryKey) throw new SqlError(`cannot update primary key ${column.name}`, column.position);
    return { index, value: checkAssignable(columns[index], value) };
  });
  return { ...query, assignments };
}

export function checkDelete(catalog: Catalog, statement: Delete): BoundQuery {
  return bindQuery(catalog, statement);
}

export function checkInsert(catalog: Catalog, statement: Insert): { table: TableHandle; row: Row } {
  const table = findTable(catalog, statement.table);
  const { columns } = table.def;
  const { values } = statement;
  if (statement.columns !== null) checkUnique(statement.columns);
  const targets = statement.columns?.map((name) => findColumn(table, name)) ?? columns.map((_, i) => i);
  if (values.length !== targets.length) {
    throw new SqlError(`expected ${targets.length} values, found ${values.length}`, values[0].position);
  }
  const missing = columns.find((_, i) => !targets.includes(i));
  if (missing !== undefined) {
    throw new SqlError(`missing a value for column ${missing.name} (there is no NULL)`, statement.table.position);
  }
  const row: Row = new Array(columns.length);
  targets.forEach((index, i) => { row[index] = checkAssignable(columns[index], values[i]); });
  return { table, row };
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
