import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlError } from '../src/sql/errors.ts';
import { tokenize } from '../src/sql/tokenizer.ts';

const texts = (sql: string) => tokenize(sql).map((token) => token.text);

test('keywords are case-insensitive and names keep their case', () => {
  assert.deepEqual(tokenize('sElEcT Foo_1').map(({ kind, text }) => [kind, text]), [
    ['keyword', 'SELECT'], ['identifier', 'Foo_1'], ['end', ''],
  ]);
});

test('operators split at the longest match', () => {
  assert.deepEqual(texts('a<=b>=c!=d<-1'), ['a', '<=', 'b', '>=', 'c', '!=', 'd', '<', '-', '1', '']);
});

test('strings unescape doubled quotes and may span lines', () => {
  assert.deepEqual(texts("'it''s' '' ''''"), ["it's", '', "'", '']);
  const [string, after] = tokenize("'a\nb' x");
  assert.equal(string.text, 'a\nb');
  assert.deepEqual(after.position, { line: 2, column: 4 });
});

test('positions count lines and columns from 1', () => {
  assert.deepEqual(tokenize('a\n  b\r\nc').map((token) => token.position), [
    { line: 1, column: 1 }, { line: 2, column: 3 }, { line: 3, column: 1 }, { line: 3, column: 2 },
  ]);
});

for (const [sql, message, line, column] of [
  ["x\n 'open", /unterminated string/, 2, 2],
  ['a = 12abc', /malformed number/, 1, 5],
  ['a ! b', /unexpected character "!"/, 1, 3],
  ['a = 😀', /unexpected character "😀"/, 1, 5],
] as const) {
  test(`rejects ${JSON.stringify(sql)}`, () => {
    assert.throws(() => tokenize(sql), (error: unknown) => {
      assert.ok(error instanceof SqlError);
      assert.match(error.message, message);
      assert.deepEqual(error.position, { line, column });
      return true;
    });
  });
}
