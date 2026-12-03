import type { Position } from './errors.ts';

export interface Name {
  name: string;
  position: Position;
}

export interface Literal {
  kind: 'literal';
  value: number | string;
  position: Position;
}

export interface ColumnRef extends Name {
  kind: 'column';
}

export type Operand = Literal | ColumnRef;

export type ComparisonOperator = '=' | '!=' | '<' | '<=' | '>' | '>=';

export interface Comparison {
  kind: 'comparison';
  operator: ComparisonOperator;
  left: Operand;
  right: Operand;
  position: Position;
}

export type Condition =
  | Comparison
  | { kind: 'not'; operand: Condition }
  // Chains are stored flat, so that long ones do not nest deeply.
  | { kind: 'and' | 'or'; operands: Condition[] };

export interface ColumnDefinition extends Name {
  type: 'INT' | 'TEXT';
  /** Maximum length in bytes; 0 for INT. */
  size: number;
}

export interface CreateTable {
  kind: 'create-table';
  table: Name;
  columns: ColumnDefinition[];
  primaryKey: Name;
}

export interface CreateIndex {
  kind: 'create-index';
  index: Name;
  table: Name;
  column: Name;
}

export interface DropTable {
  kind: 'drop-table';
  table: Name;
}

export interface Insert {
  kind: 'insert';
  table: Name;
  /** Null when the statement lists no columns, meaning all in schema order. */
  columns: Name[] | null;
  values: Literal[];
}

export interface Select {
  kind: 'select';
  table: Name;
  /** Null for `*`. */
  columns: Name[] | null;
  where: Condition | null;
}

export interface Update {
  kind: 'update';
  table: Name;
  assignments: { column: Name; value: Literal }[];
  where: Condition | null;
}

export interface Delete {
  kind: 'delete';
  table: Name;
  where: Condition | null;
}

export interface Explain {
  kind: 'explain';
  statement: Select | Update | Delete;
}

export interface TransactionControl {
  kind: 'begin' | 'commit' | 'rollback';
}

export type Statement =
  | CreateTable | CreateIndex | DropTable
  | Insert | Select | Update | Delete
  | Explain | TransactionControl;
