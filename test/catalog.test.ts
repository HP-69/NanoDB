import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Catalog } from '../src/catalog/catalog.ts';
import { CATALOG_ROW_SIZE, decodeCatalogRow, encodeCatalogRow } from '../src/catalog/codec.ts';
import { TableHandle } from '../src/catalog/handles.ts';
import { rowSize, type CatalogObject, type Column } from '../src/catalog/schema.ts';
import { Pager } from '../src/storage/pager.ts';
import { temporaryDatabase, withoutFsync } from './helpers.ts';

const COLUMNS: Column[] = [{ name: 'id', type: 'INT', size: 0 }, { name: 'name', type: 'TEXT', size: 20 }];

test('the largest possible definitions fit in a 704-byte row', () => {
  const columns = Array.from({ length: 16 }, (_, i): Column => ({
    name: String.fromCharCode(97 + i).repeat(32), type: i === 15 ? 'INT' : 'TEXT', size: i === 15 ? 0 : 80,
  }));
  const objects: CatalogObject[] = [
    { kind: 'table', id: 1, name: 't'.repeat(64), root: 0xffffffff, columns, primaryKey: 15 },
    { kind: 'index', id: 2, name: 'i'.repeat(64), root: 7, tableId: 1, column: 14 },
  ];
  for (const object of objects) {
    const row = encodeCatalogRow(object);
    assert.equal(row.length, CATALOG_ROW_SIZE);
    assert.deepEqual(decodeCatalogRow(object.id, row), object);
  }
});

test('definitions persist, reload after rollback and disappear when dropped', (t) => {
  withoutFsync(t);
  const path = temporaryDatabase(t);
  let pager = new Pager(path);
  let catalog = new Catalog(pager);
  pager.begin();
  for (let i = 0; i < 30; i++) {
    catalog.createTable(`t${i}`, COLUMNS, 0);
    catalog.createIndex(`i${i}`, catalog.find(`t${i}`) as TableHandle, 1);
  }
  pager.commit();

  pager.begin();
  catalog.createTable('temporary', COLUMNS, 0);
  pager.rollback();
  catalog.reload();
  assert.equal(catalog.find('temporary'), undefined);
  pager.close();

  pager = new Pager(path);
  catalog = new Catalog(pager);
  assert.equal(catalog.tables().length, 30);
  const table = catalog.find('T7') as TableHandle;
  assert.equal(table.def.name, 't7');
  assert.deepEqual(table.indexes.map((index) => index.def.name), ['i7']);

  pager.begin();
  catalog.dropTable(table);
  pager.commit();
  catalog.reload();
  assert.equal(catalog.find('t7'), undefined);
  assert.equal(catalog.find('i7'), undefined);
  pager.close();
});

test('scan bounds outside the INT range are clamped', (t) => {
  withoutFsync(t);
  const pager = new Pager(temporaryDatabase(t));
  const catalog = new Catalog(pager);
  pager.begin();
  catalog.createTable('t', COLUMNS, 0);
  const table = catalog.find('t') as TableHandle;
  const extremes = [-2147483648, 0, 2147483647];
  for (const pk of extremes) {
    const row = Buffer.alloc(rowSize(COLUMNS));
    row.writeInt32BE(pk);
    assert.equal(table.insert(pk, row), true);
  }
  const scan = (lo?: number, hi?: number) => [...table.scan(lo, hi)].map((row) => row.readInt32BE(0));
  assert.deepEqual(scan(), extremes);
  assert.deepEqual(scan(2147483648), []);
  assert.deepEqual(scan(undefined, -2147483649), []);
  assert.deepEqual(scan(-1, 5), [0]);
  pager.close();
});
