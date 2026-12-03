import { columnSize, rowSize, type Column } from '../catalog/schema.ts';

export type Value = number | string;
export type Row = Value[];

/** Encodes values in schema order. They must already have been type-checked. */
export function encodeRow(columns: Column[], row: Row): Buffer {
  const out = Buffer.alloc(rowSize(columns));
  let at = 0;
  columns.forEach((column, i) => {
    const value = row[i];
    if (typeof value === 'number') out.writeInt32BE(value, at);
    else out.writeUInt32BE(out.write(value, at + 4, column.size, 'utf8'), at);
    at += columnSize(column);
  });
  return out;
}

export function decodeRow(columns: Column[], data: Buffer): Row {
  let at = 0;
  return columns.map((column) => {
    const start = at;
    at += columnSize(column);
    if (column.type === 'INT') return data.readInt32BE(start);
    return data.toString('utf8', start + 4, start + 4 + data.readUInt32BE(start));
  });
}
