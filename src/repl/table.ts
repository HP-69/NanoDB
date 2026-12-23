/** Makes control characters visible, since a line break would tear the table apart. */
function printable(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f-\u009f]/g, (char) => {
    if (char === '\n') return '\\n';
    if (char === '\t') return '\\t';
    if (char === '\r') return '\\r';
    return `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`;
  });
}

export function formatCount(count: number): string {
  return `(${count} ${count === 1 ? 'row' : 'rows'})`;
}

/** Formats rows as an ASCII table with numbers aligned to the right. */
export function formatTable(columns: { name: string; type: 'INT' | 'TEXT' }[], rows: (number | string)[][]): string {
  const cells = rows.map((row) => row.map((value) => printable(String(value))));
  const width = (text: string) => [...text].length;
  const widths = columns.map(({ name }, i) => cells.reduce((max, row) => Math.max(max, width(row[i])), width(name)));

  const line = (row: string[], rightAlign: (i: number) => boolean) => {
    const padded = row.map((text, i) => {
      const padding = ' '.repeat(widths[i] - width(text));
      return rightAlign(i) ? padding + text : text + padding;
    });
    return `| ${padded.join(' | ')} |`;
  };
  const rule = `+${widths.map((n) => '-'.repeat(n + 2)).join('+')}+`;
  return [
    rule,
    line(columns.map(({ name }) => name), () => false),
    rule,
    ...cells.map((row) => line(row, (i) => columns[i].type === 'INT')),
    ...(rows.length > 0 ? [rule] : []),
    formatCount(rows.length),
  ].join('\n');
}
