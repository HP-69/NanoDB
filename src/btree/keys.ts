/** Maps signed 32-bit order onto unsigned 32-bit order by flipping the sign bit. */
export function encodeInt(value: number): number {
  // `^` yields a signed result in JavaScript, hence the final `>>> 0`.
  return ((value >>> 0) ^ 0x80000000) >>> 0;
}

export function decodeInt(encoded: number): number {
  return (encoded ^ 0x80000000) | 0;
}

export function fnv1a(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export function tableKey(pk: number): bigint {
  return BigInt(encodeInt(pk));
}

/** The 32-bit index prefix for a value. TEXT is hashed, so different values may share one. */
export function columnKey(value: number | string): number {
  return typeof value === 'number' ? encodeInt(value) : fnv1a(Buffer.from(value, 'utf8'));
}

export function indexKey(colKey: number, pk: number): bigint {
  return (BigInt(colKey) << 32n) | BigInt(encodeInt(pk));
}

/** Extracts the primary key from a table key or an index key. */
export function primaryKeyOf(key: bigint): number {
  return decodeInt(Number(key & 0xffffffffn));
}
