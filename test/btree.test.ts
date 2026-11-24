import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { BTree, type TreeLimits } from '../src/btree/btree.ts';
import { checkTree } from '../src/btree/inspect.ts';
import * as node from '../src/btree/node.ts';
import { Pager } from '../src/storage/pager.ts';
import { Random, temporaryDatabase, withoutFsync } from './helpers.ts';

const TINY: TreeLimits = { leafCapacity: 3, internalCapacity: 3 };

function newTree(t: TestContext, limits?: TreeLimits, valueSize = 8): BTree {
  withoutFsync(t);
  const pager = new Pager(temporaryDatabase(t));
  t.after(() => pager.close());
  pager.begin();
  return new BTree(pager, BTree.create(pager), valueSize, limits);
}

function valueOf(n: number | bigint): Buffer {
  const value = Buffer.alloc(8);
  value.writeBigUInt64BE(BigInt(n));
  return value;
}

const keysOf = (tree: BTree, lo?: bigint, hi?: bigint) => [...tree.scan(lo, hi)].map((cell) => cell.key);

test('node capacities match the file format', () => {
  assert.equal(node.INTERNAL_CAPACITY, 340);
  assert.equal(node.leafCapacity(1354), 3);
  assert.equal(node.leafCapacity(1355), 2);
  assert.equal(node.leafCapacity(0), 510);
});

test('get, insert, update and delete on a single leaf', (t) => {
  const tree = newTree(t);
  for (const key of [5n, 1n, 3n]) assert.equal(tree.insert(key, valueOf(key)), true);
  assert.equal(tree.insert(3n, valueOf(99)), false);
  assert.deepEqual(tree.get(3n), valueOf(3));
  assert.deepEqual(keysOf(tree), [1n, 3n, 5n]);
  assert.equal(tree.update(3n, valueOf(4)), true);
  assert.equal(tree.update(4n, valueOf(4)), false);
  assert.deepEqual(tree.get(3n), valueOf(4));
  assert.equal(tree.delete(3n), true);
  assert.equal(tree.delete(3n), false);
  assert.equal(tree.get(3n), null);
});

test('a leaf split keeps ceil((capacity + 1) / 2) cells on the left', (t) => {
  const tree = newTree(t, TINY);
  for (const key of [1n, 2n, 3n, 4n]) tree.insert(key, valueOf(key));
  const root = tree.pager.readable(tree.root);
  assert.equal(node.nodeType(root), node.INTERNAL);
  assert.equal(node.cellCount(root), 1);
  assert.equal(node.internalKey(root, 0), 2n);
  const left = tree.pager.readable(node.childAt(root, 0));
  assert.equal(node.cellCount(left), 2);
  assert.equal(node.link(left), node.childAt(root, 1));
});

test('an internal split promotes the middle key to the parent', (t) => {
  const tree = newTree(t, TINY);
  for (let key = 1n; key <= 10n; key++) tree.insert(key, valueOf(key));
  // Separators 2, 4, 6, 8 overflow a 3-key node, so k[2] = 6 moves up.
  const root = tree.pager.readable(tree.root);
  assert.equal(node.cellCount(root), 1);
  assert.equal(node.internalKey(root, 0), 6n);
  assert.equal(node.cellCount(tree.pager.readable(node.childAt(root, 0))), 2);
  assert.equal(node.cellCount(tree.pager.readable(node.childAt(root, 1))), 1);
  checkTree(tree);
});

for (const [name, order] of [
  ['ascending', (i: number) => i],
  ['descending', (i: number) => 499 - i],
  ['scattered', (i: number) => (i * 211) % 500],
] as const) {
  test(`${name} inserts build a valid deep tree`, (t) => {
    const tree = newTree(t, TINY);
    for (let i = 0; i < 500; i++) {
      tree.insert(BigInt(order(i)), valueOf(order(i)));
      checkTree(tree);
    }
    assert.ok(checkTree(tree).depth >= 5);
    assert.deepEqual(keysOf(tree), Array.from({ length: 500 }, (_, i) => BigInt(i)));
  });
}

test('full-size nodes split correctly', (t) => {
  const tree = newTree(t, {}, 1354);
  for (let i = 0; i < 3000; i++) tree.insert(BigInt((i * 1009) % 3000), Buffer.alloc(1354, i));
  const { depth, cells } = checkTree(tree);
  assert.equal(cells, 3000);
  assert.equal(depth, 3);
});

test('scans respect both bounds and skip emptied leaves', (t) => {
  const tree = newTree(t, TINY);
  for (let key = 0n; key < 100n; key++) tree.insert(key, valueOf(key));
  assert.deepEqual(keysOf(tree, 10n, 13n), [10n, 11n, 12n, 13n]);
  assert.deepEqual(keysOf(tree, 13n, 10n), []);
  for (let key = 5n; key < 95n; key++) tree.delete(key);
  assert.deepEqual(keysOf(tree, 3n, 96n), [3n, 4n, 95n, 96n]);
  for (let key = 0n; key < 100n; key++) tree.delete(key);
  assert.deepEqual(keysOf(tree), []);
  for (let key = 0n; key < 100n; key++) assert.equal(tree.insert(key, valueOf(key)), true);
  assert.equal(checkTree(tree).cells, 100);
});

test('keys use the full unsigned 64-bit range', (t) => {
  const tree = newTree(t, TINY);
  const keys = [0n, 1n, 1n << 31n, 1n << 32n, 1n << 63n, (1n << 64n) - 1n];
  for (const key of keys.toReversed()) tree.insert(key, valueOf(key));
  assert.deepEqual(keysOf(tree), keys);
});

test('random operations agree with a Map', (t) => {
  for (let seed = 1; seed <= 10; seed++) {
    const random = new Random(seed);
    const tree = newTree(t, { leafCapacity: 3 + (seed % 3), internalCapacity: 3 + (seed % 2) });
    const model = new Map<bigint, Buffer>();
    for (let i = 0; i < 3000; i++) {
      const key = BigInt(random.below(400));
      const value = valueOf(random.below(1e9));
      const operation = random.below(4);
      if (operation <= 1) {
        assert.equal(tree.insert(key, value), !model.has(key));
        if (!model.has(key)) model.set(key, value);
      } else if (operation === 2) {
        assert.equal(tree.update(key, value), model.has(key));
        if (model.has(key)) model.set(key, value);
      } else {
        assert.equal(tree.delete(key), model.delete(key));
      }
      if (i % 50 === 0) checkTree(tree);
    }
    checkTree(tree);
    const expected = [...model].sort(([a], [b]) => (a < b ? -1 : 1));
    assert.deepEqual([...tree.scan()].map(({ key, value }) => [key, Buffer.from(value)]), expected);
  }
});
