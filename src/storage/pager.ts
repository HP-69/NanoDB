import fs from 'node:fs';
import { PAGE_SIZE, Wal, readFully, writeFully, type PageImage } from '../txn/wal.ts';

export { PAGE_SIZE };
export const MAGIC = 'NANODB01';
/** Written by earlier versions. The format is otherwise the same, so such files still open. */
export const LEGACY_MAGIC = 'MINIDB01';
/** A commit that leaves more PAGE records than this in the log triggers a checkpoint. */
export const CHECKPOINT_THRESHOLD = 1000;

const PAGE_SIZE_OFFSET = 8;
const PAGE_COUNT_OFFSET = 12;
const CATALOG_ROOT_OFFSET = 16;

/** What is needed to undo everything since some point in time. */
interface UndoFrame {
  /** Pages numbered from here on did not exist yet, so undoing just drops them. */
  firstNewPage: number;
  beforeImages: Map<number, Buffer>;
}

function fileSize(path: string): number {
  return fs.statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}

function fsyncDirectoryOf(path: string): void {
  let fd: number;
  try {
    fd = fs.openSync(path.replace(/[^/\\]*$/, '') || '.', 'r');
  } catch {
    return; // Windows cannot open directories, and does not need this.
  }
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/** Creates the file under a temporary name first, so a crash never leaves half a header. */
function createDatabaseFile(path: string): void {
  const header = Buffer.alloc(PAGE_SIZE);
  header.write(MAGIC, 0, 'latin1');
  header.writeUInt32BE(PAGE_SIZE, PAGE_SIZE_OFFSET);
  header.writeUInt32BE(1, PAGE_COUNT_OFFSET);

  const temporary = `${path}-init`;
  const fd = fs.openSync(temporary, 'w');
  try {
    writeFully(fd, header, 0);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(temporary, path);
}

/**
 * Owns the database file: a page cache that never evicts, plus transactions.
 * Only `writable()` and `allocate()` may lead to a changed page; both record
 * what is needed to roll back.
 */
export class Pager {
  private readonly fd: number;
  private readonly wal: Wal;
  private readonly cache = new Map<number, Buffer>();
  /** Committed pages that are in the log but not yet in the database file. */
  private readonly unflushed = new Set<number>();
  private transaction: UndoFrame | null = null;
  private statement: UndoFrame | null = null;

  constructor(path: string) {
    const walPath = `${path}-wal`;
    if (fileSize(path) === 0) {
      if (fileSize(walPath) > 0) {
        throw new Error(`${walPath} exists but ${path} is missing or empty; restore the database file or remove the log`);
      }
      createDatabaseFile(path);
    }

    this.fd = fs.openSync(path, 'r+');
    let wal: Wal | undefined;
    try {
      // The header must be checked before the log is opened, so that pointing
      // us at some unrelated file never modifies anything.
      this.verifyHeader(path);
      wal = this.wal = new Wal(walPath);
      fsyncDirectoryOf(path);
      this.recover(path);
    } catch (error) {
      wal?.close();
      fs.closeSync(this.fd);
      throw error;
    }
  }

  private verifyHeader(path: string): void {
    const header = readFully(this.fd, PAGE_SIZE, 0);
    const magic = header.toString('latin1', 0, MAGIC.length);
    if ((magic !== MAGIC && magic !== LEGACY_MAGIC) || header.length < PAGE_SIZE) {
      throw new Error(`${path} is not a NanoDB database`);
    }
    const pageSize = header.readUInt32BE(PAGE_SIZE_OFFSET);
    if (pageSize !== PAGE_SIZE) throw new Error(`${path} has unsupported page size ${pageSize}`);
  }

  private recover(path: string): void {
    for (const txn of this.wal.recover()) {
      for (const { pageNo, data } of txn.pages) {
        this.cache.set(pageNo, Buffer.from(data));
        this.unflushed.add(pageNo);
      }
    }
    this.checkpoint();

    const size = fs.fstatSync(this.fd).size;
    if (size % PAGE_SIZE !== 0) {
      throw new Error(`${path} is corrupted: size ${size} is not a multiple of ${PAGE_SIZE}`);
    }
    if (size < this.pageCount * PAGE_SIZE) {
      throw new Error(`${path} is corrupted: expected ${this.pageCount} pages, found ${size / PAGE_SIZE}`);
    }
  }

  // ---- Pages ----

  get pageCount(): number {
    return this.load(0).readUInt32BE(PAGE_COUNT_OFFSET);
  }

  get catalogRoot(): number {
    return this.load(0).readUInt32BE(CATALOG_ROOT_OFFSET);
  }

  set catalogRoot(pageNo: number) {
    this.writable(0).writeUInt32BE(pageNo, CATALOG_ROOT_OFFSET);
  }

  private load(pageNo: number): Buffer {
    let page = this.cache.get(pageNo);
    if (page === undefined) {
      page = readFully(this.fd, PAGE_SIZE, pageNo * PAGE_SIZE);
      if (page.length !== PAGE_SIZE) throw new Error(`database is corrupted: cannot read page ${pageNo}`);
      this.cache.set(pageNo, page);
    }
    return page;
  }

  /** Returns a page for reading. Callers must not modify it. */
  readable(pageNo: number): Buffer {
    if (pageNo >= this.pageCount) throw new Error(`database is corrupted: page ${pageNo} does not exist`);
    return this.load(pageNo);
  }

  /** Returns a page for modification, saving its before-image first if needed. */
  writable(pageNo: number): Buffer {
    if (this.transaction === null) throw new Error('internal error: page modified outside a transaction');
    const page = this.readable(pageNo);
    for (const frame of [this.transaction, this.statement]) {
      if (frame !== null && pageNo < frame.firstNewPage && !frame.beforeImages.has(pageNo)) {
        frame.beforeImages.set(pageNo, Buffer.from(page));
      }
    }
    return page;
  }

  /** Adds a zero-filled page at the end of the database and returns its number. */
  allocate(): number {
    const header = this.writable(0);
    const pageNo = header.readUInt32BE(PAGE_COUNT_OFFSET);
    header.writeUInt32BE(pageNo + 1, PAGE_COUNT_OFFSET);
    this.cache.set(pageNo, Buffer.alloc(PAGE_SIZE));
    return pageNo;
  }

  // ---- Transactions ----

  get inTransaction(): boolean {
    return this.transaction !== null;
  }

  private newFrame(): UndoFrame {
    return { firstNewPage: this.pageCount, beforeImages: new Map() };
  }

  private undo(frame: UndoFrame): void {
    const end = this.pageCount;
    for (let pageNo = frame.firstNewPage; pageNo < end; pageNo++) this.cache.delete(pageNo);
    for (const [pageNo, image] of frame.beforeImages) image.copy(this.load(pageNo));
  }

  begin(): void {
    if (this.transaction !== null) throw new Error('a transaction is already active');
    this.transaction = this.newFrame();
  }

  /** On failure the transaction stays open and must be rolled back. */
  commit(): void {
    if (this.transaction === null) throw new Error('no transaction is active');
    const changed: PageImage[] = [];
    for (const [pageNo, before] of this.transaction.beforeImages) {
      const data = this.load(pageNo);
      if (!data.equals(before)) changed.push({ pageNo, data });
    }
    changed.sort((a, b) => a.pageNo - b.pageNo);
    for (let pageNo = this.transaction.firstNewPage; pageNo < this.pageCount; pageNo++) {
      changed.push({ pageNo, data: this.load(pageNo) });
    }

    if (changed.length > 0) this.wal.append(changed);
    this.transaction = null;
    this.statement = null;
    for (const { pageNo } of changed) this.unflushed.add(pageNo);

    if (this.wal.pageRecords > CHECKPOINT_THRESHOLD) {
      try {
        this.checkpoint();
      } catch {
        // The commit is already durable in the log, so it succeeded. The next
        // commit retries the checkpoint, and close() reports a lasting failure.
      }
    }
  }

  rollback(): void {
    if (this.transaction === null) throw new Error('no transaction is active');
    this.undo(this.transaction);
    this.transaction = null;
    this.statement = null;
  }

  /** Marks the start of a statement, so it alone can be undone inside a transaction. */
  beginStatement(): void {
    this.statement = this.newFrame();
  }

  endStatement(): void {
    this.statement = null;
  }

  rollbackStatement(): void {
    if (this.statement === null) throw new Error('internal error: no statement is active');
    this.undo(this.statement);
    this.statement = null;
  }

  // ---- Checkpoint ----

  /**
   * Copies committed pages from the log into the database file, then empties the
   * log. The file is synced before the log is cut, so a crash at any point can
   * be repaired by replaying the log again.
   */
  checkpoint(): void {
    if (this.transaction !== null) throw new Error('cannot checkpoint during a transaction');
    if (this.unflushed.size > 0) {
      for (const pageNo of [...this.unflushed].sort((a, b) => a - b)) {
        writeFully(this.fd, this.load(pageNo), pageNo * PAGE_SIZE);
      }
      fs.fsyncSync(this.fd);
    }
    if (this.wal.byteLength > 0) this.wal.truncate();
    this.unflushed.clear();
  }

  /** Rolls back any open transaction, checkpoints, and closes both files. */
  close(): void {
    try {
      if (this.transaction !== null) this.rollback();
      this.checkpoint();
    } finally {
      this.wal.close();
      fs.closeSync(this.fd);
    }
  }
}
