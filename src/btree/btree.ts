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
    const { leaf, index, found } = this.locate(key);
    if (found) return false;

    const cell = Buffer.alloc(this.cellSize);
    cell.writeBigUInt64BE(key, 0);
    value.copy(cell, 8);

    if (node.cellCount(this.pager.readable(leaf)) < this.leafCapacity) {
      node.insertCell(this.pager.writable(leaf), index, cell);
    } else {
      throw new Error('leaf is full');
    }
    return true;
  }
}
