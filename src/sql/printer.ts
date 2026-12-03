import type { Condition, Name, Operand, Statement } from './ast.ts';

export function literalToSql(value: number | string): string {
  return typeof value === 'number' ? String(value) : `'${value.replaceAll("'", "''")}'`;
}

function operandToSql(operand: Operand): string {
  return operand.kind === 'column' ? operand.name : literalToSql(operand.value);
}

/** Parenthesizes every nested AND and OR, so that parsing the result gives the same tree. */
export function conditionToSql(condition: Condition): string {
  const nested = (operand: Condition): string => {
    const sql = conditionToSql(operand);
    return operand.kind === 'and' || operand.kind === 'or' ? `(${sql})` : sql;
  };
  switch (condition.kind) {
    case 'comparison':
      return `${operandToSql(condition.left)} ${condition.operator} ${operandToSql(condition.right)}`;
    case 'not':
      return `NOT ${nested(condition.operand)}`;
    case 'and':
    case 'or':
      return condition.operands.map(nested).join(` ${condition.kind.toUpperCase()} `);
  }
}

function whereToSql(where: Condition | null): string {
  return where === null ? '' : ` WHERE ${conditionToSql(where)}`;
}

function namesToSql(names: Name[]): string {
  return names.map(({ name }) => name).join(', ');
}

export function createTableToSql(
  table: string,
  columns: { name: string; type: 'INT' | 'TEXT'; size: number }[],
  primaryKey: string,
): string {
  const definitions = columns.map(({ name, type, size }) => `${name} ${type === 'INT' ? 'INT' : `TEXT(${size})`}`);
  return `CREATE TABLE ${table} (${definitions.join(', ')}, PRIMARY KEY (${primaryKey}))`;
}

export function createIndexToSql(index: string, table: string, column: string): string {
  return `CREATE INDEX ${index} ON ${table} (${column})`;
}

export function statementToSql(statement: Statement): string {
  switch (statement.kind) {
    case 'create-table':
      return createTableToSql(statement.table.name, statement.columns, statement.primaryKey.name);
    case 'create-index':
      return createIndexToSql(statement.index.name, statement.table.name, statement.column.name);
    case 'drop-table':
      return `DROP TABLE ${statement.table.name}`;
    case 'insert': {
      const columns = statement.columns === null ? '' : ` (${namesToSql(statement.columns)})`;
      const values = statement.values.map(({ value }) => literalToSql(value)).join(', ');
      return `INSERT INTO ${statement.table.name}${columns} VALUES (${values})`;
    }
    case 'select': {
      const columns = statement.columns === null ? '*' : namesToSql(statement.columns);
      return `SELECT ${columns} FROM ${statement.table.name}${whereToSql(statement.where)}`;
    }
    case 'update': {
      const assignments = statement.assignments.map(({ column, value }) => `${column.name} = ${literalToSql(value.value)}`);
      return `UPDATE ${statement.table.name} SET ${assignments.join(', ')}${whereToSql(statement.where)}`;
    }
    case 'delete':
      return `DELETE FROM ${statement.table.name}${whereToSql(statement.where)}`;
    case 'explain':
      return `EXPLAIN ${statementToSql(statement.statement)}`;
    default:
      return statement.kind.toUpperCase();
  }
}
