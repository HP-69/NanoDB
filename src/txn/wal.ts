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
