import type { Pager } from '../storage/pager.ts';
import * as node from './node.ts';

export interface TreeLimits {
  /** Lower the node capacities so that tests get deep trees from few rows. */
  leafCapacity?: number;
  internalCapacity?: number;
}

/** One step of a descent: which child was taken on which internal page. */
interface Step {
  pageNo: number;
  child: number;
}

/** A B+ tree from uint64 keys to values of one fixed size. Its root page never moves. */
export class BTree {
  readonly pager: Pager;
  readonly root: number;
  readonly cellSize: number;
  readonly leafCapacity: number;
  readonly internalCapacity: number;

  constructor(pager: Pager, root: number, valueSize: number, limits: TreeLimits = {}) {
    this.pager = pager;
    this.root = root;
    this.cellSize = 8 + valueSize;
    this.leafCapacity = limits.leafCapacity ?? node.leafCapacity(valueSize);
    this.internalCapacity = limits.internalCapacity ?? node.INTERNAL_CAPACITY;
  }

  /** Allocates an empty tree and returns its root page. */
  static create(pager: Pager): number {
    const root = pager.allocate();
    node.writeNode(pager.writable(root), {
      type: node.LEAF, root: true, count: 0, link: 0, cells: Buffer.alloc(0),
    });
    return root;
  }

  private descend(key: bigint): { path: Step[]; leaf: number } {
    const path: Step[] = [];
    let pageNo = this.root;
    let page = this.pager.readable(pageNo);
    while (node.nodeType(page) === node.INTERNAL) {
      const child = node.findChild(page, key);
      path.push({ pageNo, child });
      pageNo = node.childAt(page, child);
      page = this.pager.readable(pageNo);
    }
    return { path, leaf: pageNo };
  }

  private locate(key: bigint): { path: Step[]; leaf: number; index: number; found: boolean } {
    const { path, leaf } = this.descend(key);
    const page = this.pager.readable(leaf);
    const index = node.findInLeaf(page, key, this.cellSize);
    const found = index < node.cellCount(page) && node.leafKey(page, index, this.cellSize) === key;
    return { path, leaf, index, found };
  }

  private valueAt(page: Buffer, index: number): Buffer {
    const start = node.NODE_HEADER_SIZE + index * this.cellSize;
    return page.subarray(start + 8, start + this.cellSize);
  }

  private checkValue(value: Buffer): void {
    if (value.length !== this.cellSize - 8) {
      throw new Error(`internal error: value is ${value.length} bytes, expected ${this.cellSize - 8}`);
    }
  }

  /** Returns the value as a view into the page: valid only until the tree changes. */
  get(key: bigint): Buffer | null {
    const { leaf, index, found } = this.locate(key);
    return found ? this.valueAt(this.pager.readable(leaf), index) : null;
  }

  /** Returns false, changing nothing, if the key already exists. */
  insert(key: bigint, value: Buffer): boolean {
    this.checkValue(value);
    const { path, leaf, index, found } = this.locate(key);
    if (found) return false;

    const cell = Buffer.alloc(this.cellSize);
    cell.writeBigUInt64BE(key, 0);
    value.copy(cell, 8);

    if (node.cellCount(this.pager.readable(leaf)) < this.leafCapacity) {
      node.insertCell(this.pager.writable(leaf), index, cell);
    } else {
      this.splitLeaf(path, leaf, index, cell);
    }
    return true;
  }

  /** Overwrites an existing value. Returns false if the key does not exist. */
  update(key: bigint, value: Buffer): boolean {
    this.checkValue(value);
    const { leaf, index, found } = this.locate(key);
    if (found) value.copy(this.valueAt(this.pager.writable(leaf), index));
    return found;
  }

  /** Removes a cell without merging nodes. Returns false if the key does not exist. */
  delete(key: bigint): boolean {
    const { leaf, index, found } = this.locate(key);
    if (found) node.removeCell(this.pager.writable(leaf), index, this.cellSize);
    return found;
  }

  /**
   * Moves the root's contents into a new page and makes the root an internal node
   * above it, so that the full node can be split without moving the root.
   */
  private pushDownRoot(): number {
    const moved = this.pager.allocate();
    const root = this.pager.writable(this.root);
    const copy = this.pager.writable(moved);
    root.copy(copy);
    copy[1] = 0;
    node.writeNode(root, { type: node.INTERNAL, root: true, count: 0, link: moved, cells: Buffer.alloc(0) });
    return moved;
  }

  private splitLeaf(path: Step[], pageNo: number, index: number, cell: Buffer): void {
    if (pageNo === this.root) {
      pageNo = this.pushDownRoot();
      path = [{ pageNo: this.root, child: 0 }];
    }
    const left = this.pager.writable(pageNo);
    const cells = node.cellsWithInserted(left, index, cell);
    const total = node.cellCount(left) + 1;
    const keep = Math.ceil(total / 2);
    const cut = keep * this.cellSize;

    const newPageNo = this.pager.allocate();
    node.writeNode(this.pager.writable(newPageNo), {
      type: node.LEAF, root: false, count: total - keep, link: node.link(left), cells: cells.subarray(cut),
    });
    node.writeNode(left, {
      type: node.LEAF, root: false, count: keep, link: newPageNo, cells: cells.subarray(0, cut),
    });
    this.insertSeparator(path, pageNo, node.leafKey(left, keep - 1, this.cellSize), newPageNo);
  }

  /** Records in the parent that `left` was split at `separator`, with the rest now in `right`. */
  private insertSeparator(path: Step[], left: number, separator: bigint, right: number): void {
    const { pageNo, child } = path[path.length - 1];
    const cell = Buffer.alloc(node.INTERNAL_CELL_SIZE);
    cell.writeUInt32BE(left, 0);
    cell.writeBigUInt64BE(separator, 4);

    // The existing pointer keeps its upper bound but now leads to the right half;
    // the new cell in front of it leads to the left half.
    const parent = this.pager.writable(pageNo);
    node.setChildAt(parent, child, right);
    if (node.cellCount(parent) < this.internalCapacity) node.insertCell(parent, child, cell);
    else this.splitInternal(path, child, cell);
  }

  private splitInternal(path: Step[], index: number, cell: Buffer): void {
    let { pageNo } = path[path.length - 1];
    let parents = path.slice(0, -1);
    if (pageNo === this.root) {
      pageNo = this.pushDownRoot();
      parents = [{ pageNo: this.root, child: 0 }];
    }
    const left = this.pager.writable(pageNo);
    const cells = node.cellsWithInserted(left, index, cell);
    const total = node.cellCount(left) + 1;
    const middle = Math.floor(total / 2);
    const at = middle * node.INTERNAL_CELL_SIZE;
    const middleChild = cells.readUInt32BE(at);
    const middleKey = cells.readBigUInt64BE(at + 4);

    const newPageNo = this.pager.allocate();
    node.writeNode(this.pager.writable(newPageNo), {
      type: node.INTERNAL, root: false, count: total - middle - 1, link: node.link(left),
      cells: cells.subarray(at + node.INTERNAL_CELL_SIZE),
    });
    node.writeNode(left, {
      type: node.INTERNAL, root: false, count: middle, link: middleChild, cells: cells.subarray(0, at),
    });
    this.insertSeparator(parents, pageNo, middleKey, newPageNo);
  }

  /** Positions a cursor on the first key >= `key`. */
  seek(key: bigint): Cursor {
    const { leaf, index } = this.locate(key);
    return new Cursor(this, leaf, index);
  }

  /** Yields cells with lo <= key <= hi in order. The tree must not change meanwhile. */
  *scan(lo = 0n, hi = 0xffffffffffffffffn): Generator<{ key: bigint; value: Buffer }> {
    for (const cursor = this.seek(lo); cursor.valid && cursor.key <= hi; cursor.next()) {
      yield { key: cursor.key, value: cursor.value };
    }
  }
}

/** Walks the leaf chain in key order. Any change to the tree invalidates it. */
export class Cursor {
  private readonly tree: BTree;
  private page: Buffer;
  private index: number;

  constructor(tree: BTree, leaf: number, index: number) {
    this.tree = tree;
    this.page = tree.pager.readable(leaf);
    this.index = index;
    this.skipFinishedLeaves();
  }

  private skipFinishedLeaves(): void {
    while (this.index >= node.cellCount(this.page) && node.link(this.page) !== 0) {
      this.page = this.tree.pager.readable(node.link(this.page));
      this.index = 0;
    }
  }

  get valid(): boolean {
    return this.index < node.cellCount(this.page);
  }

  get key(): bigint {
    return node.leafKey(this.page, this.index, this.tree.cellSize);
  }

  get value(): Buffer {
    const start = node.NODE_HEADER_SIZE + this.index * this.tree.cellSize;
    return this.page.subarray(start + 8, start + this.tree.cellSize);
  }

  next(): void {
    this.index++;
    this.skipFinishedLeaves();
  }
}
