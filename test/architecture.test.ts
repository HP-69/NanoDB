import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// Tests run from the project root, through npm.
const SOURCE = path.resolve('src');

/** What each layer may import, besides itself. */
const ALLOWED: Record<string, string[]> = {
  'index.ts': ['repl', 'exec'],
  repl: ['exec'],
  // The executor calls the pager for transactions, and Database wires the layers together.
  exec: ['sql', 'catalog', 'storage'],
  sql: [],
  // The catalog passes the pager on to its trees; page 0 holds its root.
  catalog: ['btree', 'storage'],
  btree: ['storage'],
  storage: ['txn'],
  txn: [],
};
const BUILT_INS = ['node:fs', 'node:readline', 'node:zlib'];

test('layers import only what is below them, and only three built-in modules', () => {
  const files = fs.readdirSync(SOURCE, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
  assert.ok(files.length > 20);
  for (const file of files) {
    const layer = file.split(path.sep)[0];
    const text = fs.readFileSync(path.join(SOURCE, file), 'utf8');
    for (const [, specifier] of text.matchAll(/from '([^']+)'/g)) {
      if (!specifier.startsWith('.')) {
        assert.ok(BUILT_INS.includes(specifier), `${file} imports ${specifier}`);
        continue;
      }
      const target = path.relative(SOURCE, path.resolve(SOURCE, path.dirname(file), specifier)).split(path.sep).join('/');
      const allowed = [layer, ...ALLOWED[layer]].some((prefix) => target === prefix || target.startsWith(`${prefix}/`));
      assert.ok(allowed, `${file} may not import ${target}`);
    }
  }
});
