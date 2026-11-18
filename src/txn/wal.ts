import zlib from 'node:zlib';

export const PAGE_SIZE = 4096;

export const RECORD_BEGIN = 1;
export const RECORD_PAGE = 2;
export const RECORD_COMMIT = 3;

export const BEGIN_SIZE = 1 + 8;
export const PAGE_RECORD_SIZE = 1 + 8 + 4 + PAGE_SIZE;
export const COMMIT_SIZE = 1 + 8 + 4;

export interface PageImage {
  pageNo: number;
  data: Buffer;
}

export interface WalTransaction {
  txid: bigint;
  pages: PageImage[];
  /** Offset of the first byte after this transaction's COMMIT record. */
  end: number;
}

export function encodeTransaction(txid: bigint, pages: PageImage[]): Buffer {
  const out = Buffer.allocUnsafe(BEGIN_SIZE + pages.length * PAGE_RECORD_SIZE + COMMIT_SIZE);
  let pos = out.writeUInt8(RECORD_BEGIN, 0);
  pos = out.writeBigUInt64BE(txid, pos);
  for (const { pageNo, data } of pages) {
    pos = out.writeUInt8(RECORD_PAGE, pos);
    pos = out.writeBigUInt64BE(txid, pos);
    pos = out.writeUInt32BE(pageNo, pos);
    pos += data.copy(out, pos, 0, PAGE_SIZE);
  }
  pos = out.writeUInt8(RECORD_COMMIT, pos);
  pos = out.writeBigUInt64BE(txid, pos);
  out.writeUInt32BE(zlib.crc32(out.subarray(0, pos)), pos);
  return out;
}

/** Decodes the transaction at `start`, or returns null if it is torn or corrupted. */
function parseTransaction(log: Buffer, start: number): WalTransaction | null {
  if (start + BEGIN_SIZE > log.length || log[start] !== RECORD_BEGIN) return null;
  const txid = log.readBigUInt64BE(start + 1);
  const pages: PageImage[] = [];
  let pos = start + BEGIN_SIZE;

  while (pos < log.length) {
    const type = log[pos];
    const size = type === RECORD_PAGE ? PAGE_RECORD_SIZE : type === RECORD_COMMIT ? COMMIT_SIZE : 0;
    if (size === 0 || pos + size > log.length) return null;
    if (log.readBigUInt64BE(pos + 1) !== txid) return null;
    if (type === RECORD_COMMIT) {
      const crc = log.readUInt32BE(pos + 9);
      if (zlib.crc32(log.subarray(start, pos + 9)) !== crc) return null;
      return { txid, pages, end: pos + size };
    }
    pages.push({ pageNo: log.readUInt32BE(pos + 9), data: log.subarray(pos + 13, pos + size) });
    pos += size;
  }
  return null;
}

/** Returns every intact transaction, stopping at the first torn or corrupted one. */
export function parseWal(log: Buffer): WalTransaction[] {
  const transactions: WalTransaction[] = [];
  let pos = 0;
  for (;;) {
    const txn = parseTransaction(log, pos);
    if (txn === null) return transactions;
    transactions.push(txn);
    pos = txn.end;
  }
}
