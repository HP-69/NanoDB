import type { BTree } from './btree.ts';
import * as node from './node.ts';

/** Describes the tree with one line per page, indented by depth. */
export function dumpTree(tree: BTree, formatKey: (key: bigint) => string): string[] {
  const lines: string[] = [];
  const visit = (pageNo: number, depth: number): void => {
    const page = tree.pager.readable(pageNo);
    const count = node.cellCount(page);
    const indent = '  '.repeat(depth);
    if (node.nodeType(page) === node.LEAF) {
      const first = count > 0 ? formatKey(node.leafKey(page, 0, tree.cellSize)) : '';
      const last = count > 0 ? formatKey(node.leafKey(page, count - 1, tree.cellSize)) : '';
      const keys = count === 0 ? 'empty' : count === 1 ? first : `${first} .. ${last}`;
      lines.push(`${indent}leaf page ${pageNo}: ${count} of ${tree.leafCapacity} cells (${keys})`);
      return;
    }
    lines.push(`${indent}internal page ${pageNo}: ${count} of ${tree.internalCapacity} keys`);
    for (let i = 0; i <= count; i++) {
      visit(node.childAt(page, i), depth + 1);
      if (i < count) lines.push(`${indent}  -- key ${formatKey(node.internalKey(page, i))}`);
    }
  };
  visit(tree.root, 0);
  return lines;
}

/** Throws if any structural invariant is violated; otherwise returns the tree's shape. */
export function checkTree(tree: BTree): { depth: number; cells: number; pages: Set<number> } {
  const pages = new Set<number>();
  const leaves: number[] = [];
  let depth = -1;
  let cells = 0;
  const fail = (pageNo: number, problem: string): never => {
    throw new Error(`invalid tree at page ${pageNo}: ${problem}`);
  };

  // Keys on a page must satisfy lower < key <= upper.
  const visit = (pageNo: number, level: number, lower: bigint, upper: bigint): void => {
    if (pages.has(pageNo)) fail(pageNo, 'page is used twice');
    pages.add(pageNo);
    const page = tree.pager.readable(pageNo);
    const count = node.cellCount(page);
    const leaf = node.nodeType(page) === node.LEAF;
    if (node.isRoot(page) !== (pageNo === tree.root)) fail(pageNo, 'wrong is_root flag');
    if (count > (leaf ? tree.leafCapacity : tree.internalCapacity)) fail(pageNo, 'too many cells');

    let previous = lower;
    for (let i = 0; i < count; i++) {
      const key = leaf ? node.leafKey(page, i, tree.cellSize) : node.internalKey(page, i);
      if (key <= previous || key > upper) fail(pageNo, `key ${key} is out of order or out of bounds`);
      if (!leaf) visit(node.childAt(page, i), level + 1, previous, key);
      previous = key;
    }
    if (leaf) {
      if (depth === -1) depth = level;
      if (depth !== level) fail(pageNo, 'leaves are at different depths');
      leaves.push(pageNo);
      cells += count;
    } else {
      if (count === 0) fail(pageNo, 'internal node has no keys');
      visit(node.childAt(page, count), level + 1, previous, upper);
    }
  };
  visit(tree.root, 1, -1n, 0xffffffffffffffffn);

  leaves.forEach((pageNo, i) => {
    if (node.link(tree.pager.readable(pageNo)) !== (leaves[i + 1] ?? 0)) fail(pageNo, 'wrong next_leaf');
  });
  return { depth, cells, pages };
}
