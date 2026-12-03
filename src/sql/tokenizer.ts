import { SqlError, type Position } from './errors.ts';

const KEYWORDS = new Set([
  'AND', 'BEGIN', 'COMMIT', 'CREATE', 'DELETE', 'DROP', 'EXPLAIN', 'FROM', 'INDEX', 'INSERT', 'INT', 'INTO',
  'KEY', 'NOT', 'ON', 'OR', 'PRIMARY', 'ROLLBACK', 'SELECT', 'SET', 'TABLE', 'TEXT', 'UPDATE', 'VALUES', 'WHERE',
]);

export interface Token {
  kind: 'keyword' | 'identifier' | 'integer' | 'string' | 'symbol' | 'end';
  /** Keywords in upper case, strings unescaped, everything else as written. */
  text: string;
  position: Position;
}

const SPACE = /\s+/y;
const WORD = /[A-Za-z_][A-Za-z0-9_]*/y;
const INTEGER = /[0-9]+/y;
const STRING = /'([^']*(?:''[^']*)*)'/y;
const SYMBOL = /!=|<=|>=|[=<>(),;*-]/y;

export function tokenize(input: string): Token[] {
  // Lone surrogates cannot be stored as UTF-8, so replace them up front.
  const sql = input.toWellFormed();
  const tokens: Token[] = [];
  let offset = 0;
  let line = 1;
  let lineStart = 0;

  const match = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = offset;
    return pattern.exec(sql);
  };

  while (offset < sql.length) {
    const position = { line, column: offset - lineStart + 1 };
    let found: RegExpExecArray | null;

    if ((found = match(SPACE))) {
      // Only the line count matters; it is updated below.
    } else if ((found = match(WORD))) {
      const upper = found[0].toUpperCase();
      if (KEYWORDS.has(upper)) tokens.push({ kind: 'keyword', text: upper, position });
      else tokens.push({ kind: 'identifier', text: found[0], position });
    } else if ((found = match(INTEGER))) {
      if (/[A-Za-z_]/.test(sql[offset + found[0].length] ?? '')) throw new SqlError('malformed number', position);
      tokens.push({ kind: 'integer', text: found[0], position });
    } else if ((found = match(STRING))) {
      tokens.push({ kind: 'string', text: found[1].replaceAll("''", "'"), position });
    } else if ((found = match(SYMBOL))) {
      tokens.push({ kind: 'symbol', text: found[0], position });
    } else if (sql[offset] === "'") {
      throw new SqlError('unterminated string', position);
    } else {
      throw new SqlError(`unexpected character ${JSON.stringify(String.fromCodePoint(sql.codePointAt(offset)!))}`, position);
    }

    for (let i = found[0].indexOf('\n'); i !== -1; i = found[0].indexOf('\n', i + 1)) {
      line++;
      lineStart = offset + i + 1;
    }
    offset += found[0].length;
  }
  tokens.push({ kind: 'end', text: '', position: { line, column: offset - lineStart + 1 } });
  return tokens;
}
