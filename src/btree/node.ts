import { PAGE_SIZE } from '../storage/pager.ts';

export const LEAF = 1;
export const INTERNAL = 2;

export const NODE_HEADER_SIZE = 10;
export const INTERNAL_CELL_SIZE = 4 + 8;
export const INTERNAL_CAPACITY = Math.floor((PAGE_SIZE - NODE_HEADER_SIZE) / INTERNAL_CELL_SIZE);

export function leafCapacity(valueSize: number): number {
  return Math.floor((PAGE_SIZE - NODE_HEADER_SIZE) / (8 + valueSize));
}

export function nodeType(page: Buffer): number {
  const type = page[0];
  if (type !== LEAF && type !== INTERNAL) throw new Error(`database is corrupted: unknown node type ${type}`);
  return type;
}

export function isRoot(page: Buffer): boolean {
  return page[1] === 1;
}

export function cellCount(page: Buffer): number {
  return page.readUInt32BE(2);
}

export function setCellCount(page: Buffer, count: number): void {
  page.writeUInt32BE(count, 2);
}

/** `next_leaf` on a leaf page, `right_child` on an internal page. */
export function link(page: Buffer): number {
  return page.readUInt32BE(6);
}

export function setLink(page: Buffer, pageNo: number): void {
  page.writeUInt32BE(pageNo, 6);
}

/** Replaces the whole contents of a node, zeroing the unused space. */
export function writeNode(
  page: Buffer,
  node: { type: number; root: boolean; count: number; link: number; cells: Buffer },
): void {
  page[0] = node.type;
  page[1] = node.root ? 1 : 0;
  setCellCount(page, node.count);
  setLink(page, node.link);
  const end = NODE_HEADER_SIZE + node.cells.copy(page, NODE_HEADER_SIZE);
  page.fill(0, end);
}

export function leafKey(page: Buffer, index: number, cellSize: number): bigint {
  return page.readBigUInt64BE(NODE_HEADER_SIZE + index * cellSize);
}

export function internalKey(page: Buffer, index: number): bigint {
  return page.readBigUInt64BE(NODE_HEADER_SIZE + index * INTERNAL_CELL_SIZE + 4);
}

/** Child number `index`; the one after the last key is the right child. */
export function childAt(page: Buffer, index: number): number {
  return index === cellCount(page) ? link(page) : page.readUInt32BE(NODE_HEADER_SIZE + index * INTERNAL_CELL_SIZE);
}

export function setChildAt(page: Buffer, index: number, pageNo: number): void {
  if (index === cellCount(page)) setLink(page, pageNo);
  else page.writeUInt32BE(pageNo, NODE_HEADER_SIZE + index * INTERNAL_CELL_SIZE);
}

/** Index of the first of `count` keys that is >= `key`, or `count` if there is none. */
function lowerBound(count: number, keyAt: (index: number) => bigint, key: bigint): number {
  let lo = 0;
  let hi = count;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (keyAt(mid) < key) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function findInLeaf(page: Buffer, key: bigint, cellSize: number): number {
  return lowerBound(cellCount(page), (i) => leafKey(page, i, cellSize), key);
}

/** Which child holds `key`. Internal keys are upper bounds, so this is also a lower bound. */
export function findChild(page: Buffer, key: bigint): number {
  return lowerBound(cellCount(page), (i) => internalKey(page, i), key);
}

export function insertCell(page: Buffer, index: number, cell: Buffer): void {
  const count = cellCount(page);
  const at = NODE_HEADER_SIZE + index * cell.length;
  page.copyWithin(at + cell.length, at, NODE_HEADER_SIZE + count * cell.length);
  cell.copy(page, at);
  setCellCount(page, count + 1);
}

export function removeCell(page: Buffer, index: number, cellSize: number): void {
  const count = cellCount(page);
  const at = NODE_HEADER_SIZE + index * cellSize;
  const end = NODE_HEADER_SIZE + count * cellSize;
  page.copyWithin(at, at + cellSize, end);
  page.fill(0, end - cellSize, end);
  setCellCount(page, count - 1);
}

/** All cells of a full node with one more inserted, in a buffer that may exceed a page. */
export function cellsWithInserted(page: Buffer, index: number, cell: Buffer): Buffer {
  const at = NODE_HEADER_SIZE + index * cell.length;
  const end = NODE_HEADER_SIZE + cellCount(page) * cell.length;
  return Buffer.concat([page.subarray(NODE_HEADER_SIZE, at), cell, page.subarray(at, end)]);
}
