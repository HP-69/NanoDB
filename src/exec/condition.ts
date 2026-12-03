import type { ComparisonOperator } from '../sql/ast.ts';
import type { Row, Value } from './row.ts';

/** Conditions after type-checking: columns are row positions and both sides have one type. */
export type BoundOperand = { kind: 'column'; index: number } | { kind: 'literal'; value: Value };

export interface BoundComparison {
  kind: 'comparison';
  operator: ComparisonOperator;
  left: BoundOperand;
  right: BoundOperand;
}

export type BoundCondition =
  | BoundComparison
  | { kind: 'not'; operand: BoundCondition }
  | { kind: 'and' | 'or'; operands: BoundCondition[] };

/** Orders two values of the same type. TEXT is ordered by its UTF-8 bytes. */
export function compareValues(a: Value, b: Value): number {
  if (typeof a === 'number') return a - (b as number);
  // JavaScript's own string order is by UTF-16 unit, which differs for some characters.
  return a === b ? 0 : Buffer.compare(Buffer.from(a), Buffer.from(b as string));
}

function compare(operator: ComparisonOperator, a: Value, b: Value): boolean {
  switch (operator) {
    case '=': return a === b;
    case '!=': return a !== b;
    case '<': return compareValues(a, b) < 0;
    case '<=': return compareValues(a, b) <= 0;
    case '>': return compareValues(a, b) > 0;
    case '>=': return compareValues(a, b) >= 0;
  }
}

export function evaluate(condition: BoundCondition, row: Row): boolean {
  const valueOf = (operand: BoundOperand) => (operand.kind === 'column' ? row[operand.index] : operand.value);
  switch (condition.kind) {
    case 'comparison': return compare(condition.operator, valueOf(condition.left), valueOf(condition.right));
    case 'not': return !evaluate(condition.operand, row);
    case 'and': return condition.operands.every((operand) => evaluate(operand, row));
    case 'or': return condition.operands.some((operand) => evaluate(operand, row));
  }
}
