import type { IndexHandle, TableHandle } from '../catalog/handles.ts';
import type { ComparisonOperator } from '../sql/ast.ts';
import type { BoundCondition } from './condition.ts';
import type { Value } from './row.ts';

/** How to find candidate rows. Every plan may return rows that do not match the WHERE clause. */
export type Plan =
  | { kind: 'point'; pk: number }
  | { kind: 'index'; index: IndexHandle; value: Value }
  /** Inclusive bounds, possibly one past the INT range; undefined means unbounded. */
  | { kind: 'range'; lo?: number; hi?: number }
  | { kind: 'full' };

/** A top-level `column <operator> literal` term. */
interface Term {
  column: number;
  operator: ComparisonOperator;
  value: Value;
}

const MIRRORED: Record<ComparisonOperator, ComparisonOperator> = {
  '=': '=', '!=': '!=', '<': '>', '<=': '>=', '>': '<', '>=': '<=',
};

/** Collects terms that every matching row must satisfy, so never anything under OR or NOT. */
function requiredTerms(condition: BoundCondition | null): Term[] {
  if (condition === null) return [];
  if (condition.kind === 'and') return condition.operands.flatMap(requiredTerms);
  if (condition.kind !== 'comparison') return [];
  const { left, operator, right } = condition;
  if (left.kind === 'column' && right.kind === 'literal') return [{ column: left.index, operator, value: right.value }];
  if (left.kind === 'literal' && right.kind === 'column') {
    return [{ column: right.index, operator: MIRRORED[operator], value: left.value }];
  }
  return [];
}

export function planQuery(table: TableHandle, where: BoundCondition | null): Plan {
  const terms = requiredTerms(where);
  const keyTerms = terms.filter((term) => term.column === table.def.primaryKey);

  const point = keyTerms.find((term) => term.operator === '=');
  if (point !== undefined) return { kind: 'point', pk: point.value as number };

  for (const { column, operator, value } of terms) {
    if (operator !== '=') continue;
    const index = table.indexes.find((candidate) => candidate.def.column === column);
    if (index !== undefined) return { kind: 'index', index, value };
  }

  let lo = -Infinity;
  let hi = Infinity;
  for (const { operator, value } of keyTerms) {
    const bound = value as number;
    if (operator === '>') lo = Math.max(lo, bound + 1);
    if (operator === '>=') lo = Math.max(lo, bound);
    if (operator === '<') hi = Math.min(hi, bound - 1);
    if (operator === '<=') hi = Math.min(hi, bound);
  }
  if (lo === -Infinity && hi === Infinity) return { kind: 'full' };
  return { kind: 'range', lo: lo === -Infinity ? undefined : lo, hi: hi === Infinity ? undefined : hi };
}
