<div align="center">

<img src="docs/assets/hero-banner.svg" alt="NanoDB — SQLite-style relational database in TypeScript" width="100%" />

<br />

[![Node.js >= 22.2.0](https://img.shields.io/badge/node-%3E%3D22.2.0-3fb950?style=flat-square&logo=node.js&logoColor=white)](package.json)
[![TypeScript 7.1](https://img.shields.io/badge/TypeScript-7.1-58a6ff?style=flat-square&logo=typescript&logoColor=white)](tsconfig.json)
[![Runtime Dependencies: 0](https://img.shields.io/badge/runtime%20deps-0-3fb950?style=flat-square)](package.json)
[![Tests: 77/77 Passing](https://img.shields.io/badge/tests-77%2F77%20passing-3fb950?style=flat-square)](#test-suite-and-ci)
[![File Format: NANODB01](https://img.shields.io/badge/format-NANODB01%20(4KB)-a371f7?style=flat-square)](#binary-formats-and-keys)
[![Built-ins: fs | readline | zlib](https://img.shields.io/badge/built--ins-fs%20%7C%20readline%20%7C%20zlib-39c5cf?style=flat-square)](#architecture)

<p>
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#dynamic-workflows">Workflows</a> &middot;
  <a href="#binary-formats-and-keys">Storage Format</a> &middot;
  <a href="#benchmarks">Benchmarks</a> &middot;
  <a href="#test-suite-and-ci">Tests</a> &middot;
  <a href="docs/presentation/index.html">Interactive Presentation</a> &middot;
  <a href="docs/architecture/README.md">Eraser.io DSL</a>
</p>

</div>

> **Interactive Offline Presentation:** Open [`docs/presentation/index.html`](docs/presentation/index.html) directly in any browser — single self-contained HTML file, zero external CDNs, zero build step. Navigate with `←` / `→`, press `Space` for auto-tour, or `F` for fullscreen.
>
> | Slide | Title | What You Can Try |
> | :---: | --- | --- |
> | 1 | **Overview** | Animated KPI counters and live 7-stage SQL-to-fsync pipeline |
> | 2 | **Architecture** | Click any layer to spotlight exact allowed imports, callers, built-ins, and source files |
> | 3 | **Planner** | Type `WHERE` clauses, toggle secondary indexes, and inspect live `EXPLAIN` output |
> | 4 | **B+ Tree** | Slide row size `0..1,354 B` for exact page capacity and trigger real `ceil((cap+1)/2)` leaf splits |
> | 5 | **Transactions** | Step through `BEGIN`, writes, failed statement rollback, failed `COMMIT`, and `ROLLBACK` |
> | 6 | **WAL Recovery** | Truncate frames, flip bits in page/CRC bytes, or simulate mid-checkpoint crashes |
> | 7 | **Benchmarks** | Toggle log/linear scale over measured Apple M5 results and estimate batch fsync savings |
> | 8 | **Encoder** | Run live `encodeInt`, `fnv1a`, `indexKey`, fixed-row hex dump, and IEEE `CRC-32` digest |

---

## Table of Contents

- [Overview and Features](#overview-and-features)
- [Quick Start](#quick-start)
- [CLI, SQL, and API Reference](#cli-sql-and-api-reference)
  - [CLI Usage](#cli-usage)
  - [Supported SQL Statements](#supported-sql-statements)
  - [Meta Commands](#meta-commands)
  - [Programmatic TypeScript API](#programmatic-typescript-api)
- [Architecture](#architecture)
  - [Layer Rules and Built-In Modules](#layer-rules-and-built-in-modules)
  - [Mermaid Dependency Graph](#mermaid-dependency-graph)
- [Dynamic Workflows](#dynamic-workflows)
  - [Database Open and Crash Recovery](#database-open-and-crash-recovery)
  - [Write Execution and Statement Rollback](#write-execution-and-statement-rollback)
  - [Query Planning and Candidate Filtering](#query-planning-and-candidate-filtering)
  - [B+ Tree Lookup and Root-Pinned Splits](#b-tree-lookup-and-root-pinned-splits)
  - [Checkpointing and Clean Shutdown](#checkpointing-and-clean-shutdown)
- [Binary Formats and Keys](#binary-formats-and-keys)
  - [Database File Header (Page 0)](#database-file-header-page-0)
  - [B+ Tree Page Layout](#b-tree-page-layout)
  - [Write-Ahead Log Frame Format](#write-ahead-log-frame-format)
  - [Catalog Row, Table Row, and Key Encodings](#catalog-row-table-row-and-key-encodings)
- [Errors and Status Reference](#errors-and-status-reference)
- [State Management and Concurrency](#state-management-and-concurrency)
- [Platform and OS Abstraction](#platform-and-os-abstraction)
- [Durability and Failure Matrix](#durability-and-failure-matrix)
- [Repository Module Map](#repository-module-map)
- [Constants, Limits, and Validation Rules](#constants-limits-and-validation-rules)
- [Editable Architecture Sources](#editable-architecture-sources)
- [Benchmarks](#benchmarks)
- [Test Suite and CI](#test-suite-and-ci)
- [Intentional Limitations](#intentional-limitations)

---

## Overview and Features

**NanoDB** (`nanodb@1.0.0`) is a small, SQLite-style relational database engine written from scratch in strict TypeScript (`erasableSyntaxOnly`, `verbatimModuleSyntax`, `nodenext`). It stores all tables, secondary indexes, and schema metadata as B+ trees inside a single `<name>.db` file paired with an append-only `<name>.db-wal` write-ahead log.

| Capability | Implementation | Source |
| --- | --- | --- |
| **Zero runtime deps** | Uses only 3 Node.js built-ins: `node:fs`, `node:readline`, `node:zlib` | `test/architecture.test.ts` |
| **Single-file storage** | `NANODB01` signature, fixed `4,096 B` pages, atomic `<name>.db-init` rename on create | `src/storage/pager.ts` |
| **Crash-safe WAL** | `BEGIN` / `PAGE` / `COMMIT` frames protected by IEEE `CRC-32` (`zlib.crc32`) + `fsyncSync` | `src/txn/wal.ts` |
| **B+ tree engine** | Pinned root pages (`pushDownRoot`), binary search lower bounds, cursor range scans, invariant checker | `src/btree/btree.ts`, `inspect.ts` |
| **Secondary indexes** | Order-preserving `INT` sign-flip & 32-bit FNV-1a hashed `TEXT` keys, always re-verified against full `WHERE` | `src/btree/keys.ts`, `src/exec/executor.ts` |
| **Query planner** | Picks `point` → `index` → `range` → `full` from top-level conjuncts (`OR`/`NOT` stay post-scan) | `src/exec/planner.ts` |
| **Two-level undo frames** | Failed statement inside `BEGIN` rolls back only itself; failed `COMMIT` rolls back entire transaction | `src/storage/pager.ts`, `src/exec/executor.ts` |
| **Strict SQL frontend** | 25 keywords, LL(1) recursive-descent parser, flat `AND`/`OR` chains, `MAX_NESTING = 200`, round-trip printer | `src/sql/` |
| **Interactive REPL** | `nanodb>` / `nanodb*>` prompt, meta commands (`.btree`, `.schema`, `.constants`), control-char-safe ASCII tables | `src/repl/` |

---

## Quick Start

Requires **Node.js >= 22.2.0** (verified on Node `v26.13.0`, Darwin arm64, Apple M5).

### macOS / Linux

```sh
npm install                  # dev dependencies only: TypeScript ^7.1.2 & @types/node ^22.20.8
npm start -- shop            # builds & opens shop.db (creates it if missing)
npm test                     # builds & runs all 77 tests via node --test
npm run bench                # builds & runs the 100,000-row benchmark
```

Piped scripts work identically once built:

```sh
npm run build
printf "CREATE TABLE users (id INT, name TEXT(32), PRIMARY KEY (id));\nINSERT INTO users VALUES (1, 'Ada');\nSELECT * FROM users;\n" | node dist/src/index.js shop
```

### Windows (PowerShell)

```powershell
npm install
npm start -- shop            # opens shop.db (creates it if missing)
npm test
npm run bench
```

### Sample Interactive Session

```text
nanodb> CREATE TABLE users (id INT, name TEXT(32), age INT, PRIMARY KEY (id));
Table users created
nanodb> CREATE INDEX users_name ON users (name);
Index users_name created
nanodb> INSERT INTO users VALUES (1, 'Ada', 36);
1 row inserted
nanodb> EXPLAIN SELECT * FROM users WHERE name = 'Ada' AND id > 0;
+-------------------------------------------------------+
| plan                                                  |
+-------------------------------------------------------+
| INDEX LOOKUP on users using users_name (name = 'Ada') |
+-------------------------------------------------------+
(1 row)
```

---

## CLI, SQL, and API Reference

### CLI Usage

```text
usage: nanodb [name]    (opens name.db; the default is nanodb.db)
```

| Behavior | Detail |
| --- | --- |
| Zero args | Opens `nanodb.db` (creating it if absent) |
| One positional arg | Opens `<name>.db` (or `<name>` unchanged if it already ends with `.db`) |
| Flags (`-*`) or `> 1` arg | Prints usage to `stderr` and exits with code `2` |
| Uncaught startup/runtime error | Prints `Error: <message>` to `stderr` and exits with code `1` |
| TTY vs piped stdin | `interactive: process.stdin.isTTY === true`; shows `nanodb>` (`nanodb*>` during open transaction) |
| Shutdown | Always executes `db.close()` in a `finally` block |

### Supported SQL Statements

One statement per line; trailing semicolon (`;`) is optional. Keywords are case-insensitive; table/column/index names preserve original case on display and compare case-insensitively (`sameName()`).

| Statement | Syntax | Notes |
| --- | --- | --- |
| `CREATE TABLE` | `CREATE TABLE name (col INT \| TEXT[(n)], ..., PRIMARY KEY (col))` | Default `TEXT` size is `255` B; PK must be a single `INT` column |
| `CREATE INDEX` | `CREATE INDEX name ON table (col)` | Shares namespace with tables; cannot index the PK column; backfills existing rows |
| `DROP TABLE` | `DROP TABLE name` | Deletes table & its indexes from catalog; pages are **not** reclaimed |
| `INSERT` | `INSERT INTO table [(col, ...)] VALUES (val, ...)` | Every column must be supplied (no `NULL`); duplicate PK throws error |
| `SELECT` | `SELECT * \| col, ... FROM table [WHERE cond]` | Full `WHERE` is always re-checked on every candidate row |
| `UPDATE` | `UPDATE table SET col = val, ... [WHERE cond]` | Cannot update the primary key; keeps all secondary indexes synchronized |
| `DELETE` | `DELETE FROM table [WHERE cond]` | Removes matching rows from table & all secondary indexes |
| `EXPLAIN` | `EXPLAIN SELECT ... \| UPDATE ... \| DELETE ...` | Describes plan without executing the statement |
| `BEGIN` | `BEGIN` | Opens a transaction `UndoFrame` (prompt switches to `nanodb*>`) |
| `COMMIT` | `COMMIT` | Appends changed/new pages to WAL and fsyncs; rolls back on failure |
| `ROLLBACK` | `ROLLBACK` | Restores before-images, drops allocated pages, and calls `catalog.reload()` |

**Operators & Precedence (loosest → tightest):** `OR` → `AND` → `NOT` → `( ... )` → comparisons (`=`, `!=`, `<`, `<=`, `>`, `>=`). Single-quoted strings unescape `''` → `'` and may span lines inside `parse()`. Note that the REPL reads line-by-line via `node:readline`, so interactive/script statements are entered one per line.

### Meta Commands

| Command | Arguments | Output |
| --- | --- | --- |
| `.tables` | none | Sorted table names, or `No tables` |
| `.schema [table]` | 0 or 1 | Reconstructed `CREATE TABLE` / `CREATE INDEX` SQL statements |
| `.btree <table>` | 1 (required) | Page-by-page tree dump for the table and each of its indexes (`value:key`) |
| `.constants` | none | Prints `page size`, `node header size`, `internal node capacity`, `index leaf capacity`, `catalog row size`, `maximum row size`, `maximum columns`, `checkpoint threshold (pages)`, and `pages in this database` |
| `.help` | none | Lists SQL syntax and meta commands |
| `.exit` | none | Handled by `repl.ts`; stops line processing and exits cleanly (closing the DB) |

### Programmatic TypeScript API

`Database` (`src/exec/database.ts`) is the single public entry point above the executor:

| Member | Signature | Behavior |
| --- | --- | --- |
| `constructor` | `new Database(path: string)` | Opens/creates file, verifies `NANODB01` header, replays WAL, initializes catalog |
| `execute` | `execute(sql: string, options?: { forceFullScan?: boolean }): Result` | Parses & executes one statement; returns `{ kind: 'rows', columns, rows }` or `{ kind: 'done', message, count }` |
| `inTransaction` | `get inTransaction(): boolean` | Reflects `pager.inTransaction` |
| `tableNames` | `tableNames(): string[]` | Sorted list of table names |
| `schema` | `schema(tableName?: string): string[]` | DDL SQL to recreate one or all tables and their indexes |
| `describeTrees` | `describeTrees(tableName: string): string[]` | Table & index B+ tree structure dump |
| `constants` | `constants(): [name: string, value: number][]` | Live storage limits plus current `pageCount` |
| `close` | `close(): void` | Rolls back any open tx, checkpoints, closes WAL and DB descriptors |

---

## Architecture

<img src="docs/assets/architecture-flow.svg" alt="NanoDB layered architecture and animated data flow" width="100%" />

### Layer Rules and Built-In Modules

Every import rule below is verified automatically by [`test/architecture.test.ts`](test/architecture.test.ts). Any import outside a layer's own directory, its allowed lower layers, or the three whitelisted Node.js built-ins fails the test suite.

| Layer | Files | LOC | Allowed Imports | Built-Ins | Responsibility |
| --- | ---: | ---: | --- | --- | --- |
| `src/index.ts` | 1 | 24 | `repl`, `exec` | — | CLI entry point, arg validation, TTY detection |
| `src/repl` | 3 | 136 | `exec` | `node:readline` | Prompt loop, meta commands, ASCII table formatter |
| `src/exec` | 6 | 647 | `sql`, `catalog`, `storage` | — | `Database` facade, typecheck, planner, executor, condition eval, row codec |
| `src/sql` | 5 | 514 | *(none)* | — | Tokenizer, LL(1) parser, AST, SQL printer, `SqlError` |
| `src/catalog` | 4 | 297 | `btree`, `storage` | — | Catalog cache, `704 B` row codec, `TableHandle` / `IndexHandle`, schema limits |
| `src/btree` | 4 | 458 | `storage` | — | B+ tree operations, `10 B` page layout, key encoding (`FNV-1a`), `dumpTree`/`checkTree` |
| `src/storage` | 1 | 276 | `txn` | `node:fs` | `Pager`: page cache, undo frames, commit/rollback, checkpoint, recovery |
| `src/txn` | 1 | 158 | *(none)* | `node:fs`, `node:zlib` | `Wal`: record encoding, `append` + `fsync`, `parseWal`, truncate |

> **Explicit layering notes** (all permitted in `ALLOWED` in `test/architecture.test.ts`):
> 1. `src/exec/executor.ts` calls `Pager` directly for `begin`, `commit`, `rollback`, `beginStatement`, `endStatement`, and `rollbackStatement`.
> 2. `src/exec/database.ts` instantiates `Pager`, `Catalog`, and `Executor` to wire the stack together.
> 3. `src/catalog` passes `Pager` to its B+ trees and updates `pager.catalogRoot` in page 0.

### Mermaid Dependency Graph

```mermaid
flowchart TD
  CLI["src/index.ts (CLI)"] --> REPL["src/repl"]
  CLI --> EXEC["src/exec"]
  REPL --> EXEC
  EXEC --> SQL["src/sql (pure)"]
  EXEC --> CAT["src/catalog"]
  EXEC -. "tx control & wiring" .-> STOR["src/storage/pager.ts"]
  CAT --> BT["src/btree"]
  CAT -. "page 0 catalogRoot" .-> STOR
  BT --> STOR
  STOR --> TXN["src/txn/wal.ts"]
  STOR --> DB[("<name>.db")]
  TXN --> WAL[("<name>.db-wal")]
```

---

## Dynamic Workflows

### Database Open and Crash Recovery

```mermaid
sequenceDiagram
  autonumber
  participant Caller
  participant DB as Database
  participant Pager
  participant WAL as Wal
  participant Disk as Filesystem
  participant Cat as Catalog

  Caller->>DB: new Database("shop.db")
  DB->>Pager: new Pager("shop.db")
  alt db file missing or 0 bytes
    Pager->>Disk: stat "shop.db-wal"
    opt wal size > 0
      Pager-->>Caller: throw Error (refuse to discard WAL)
    end
    Pager->>Disk: write "shop.db-init", fsyncSync, renameSync
  end
  Pager->>Disk: openSync("r+"), verifyHeader("NANODB01", 4096)
  Pager->>WAL: new Wal("shop.db-wal")
  Pager->>Disk: fsyncDirectoryOf(path)
  Pager->>WAL: recover()
  WAL->>WAL: parseWal() stops at first torn or bad CRC-32 tx
  WAL-->>Pager: intact WalTransaction[]
  Pager->>Pager: replay pages into cache + unflushed set
  Pager->>Pager: checkpoint() (writeFully -> fsync db -> truncate wal)
  Pager->>Disk: verify size % 4096 == 0 and >= pageCount * 4096
  DB->>Cat: new Catalog(pager)
  opt catalogRoot == 0
    Cat->>Pager: begin(), BTree.create(), commit()
  end
  Cat->>Cat: reload() all 704 B rows into Map
```

Note the **foreign file safety check**: `verifyHeader()` runs *before* opening `shop.db-wal`, so pointing NanoDB at an unrelated file never touches or creates a log file.

### Write Execution and Statement Rollback

```mermaid
flowchart TD
  Start["Executor.execute(writeStmt)"] --> InTx{"pager.inTransaction?"}

  InTx -- "No (autocommit)" --> A1["pager.begin()"]
  A1 --> A2["run(): typecheck, mutate B+ tree & indexes"]
  A2 -->|throws| A3["pager.rollback() + catalog.reload()"]
  A3 --> AErr["rethrow error (zero trace left)"]
  A2 -->|ok| A4["pager.commit() -> wal.append(sorted) + fsync"]
  A4 -->|append fails| A5["wal truncates torn tx; executor calls rollback() + reload()"]
  A4 -->|ok| A6{"wal.pageRecords > 1000?"}
  A6 -- "Yes" --> A7["checkpoint() (error deferred; tx already durable)"]
  A6 -- "No" --> ADone["return Result { kind: 'done' }"]
  A7 --> ADone

  InTx -- "Yes (inside BEGIN)" --> B1["pager.beginStatement()"]
  B1 --> B2["run(): saves before-images into BOTH tx & stmt frames"]
  B2 -->|throws| B3["pager.rollbackStatement() + catalog.reload()"]
  B3 --> BErr["rethrow error (BEGIN transaction stays open!)"]
  B2 -->|ok| B4["pager.endStatement() (changes remain uncommitted)"]
  B4 --> BDone["return Result { kind: 'done' }"]
```

### Query Planning and Candidate Filtering

`planQuery()` (`src/exec/planner.ts`) collects only **top-level conjuncts** (`AND` children) of shape `column <op> literal` (mirroring `literal <op> column`). Anything under `OR` or `NOT` is ignored by the planner and left for post-scan evaluation.

```mermaid
flowchart LR
  Where["BoundCondition"] --> Terms["requiredTerms(): flat AND conjuncts"]
  Terms --> P1{"PK '=' literal?"}
  P1 -- "Yes" --> Point["POINT LOOKUP\ntable.get(pk)"]
  P1 -- "No" --> P2{"Indexed col '=' literal?"}
  P2 -- "Yes" --> Idx["INDEX LOOKUP\nindex.lookup(value)"]
  P2 -- "No" --> P3{"PK <, <=, >, >= bounds?"}
  P3 -- "Yes" --> Rng["RANGE SCAN\ntable.scan(lo, hi)"]
  P3 -- "No" --> Full["FULL SCAN\ntable.scan()"]
  Point --> Filter["evaluate(fullWhere, row)\n(hash-collision safe!)"]
  Idx --> Filter
  Rng --> Filter
  Full --> Filter
```

For `UPDATE` and `DELETE`, `matchingRows()` materializes all matching rows **before** mutating the B+ tree, so updating an indexed column never confuses the cursor that located the row.

### B+ Tree Lookup and Root-Pinned Splits

Every B+ tree's root page number is **permanent** (stored in page 0 for the catalog, or inside the catalog row for tables and indexes). When the root overflows, `pushDownRoot()` copies the root's contents into a freshly allocated page, resets the root as an `INTERNAL` node pointing to that copy via `link`, and splits the copy normally:

```mermaid
flowchart TD
  Desc["descend(key): lowerBound on INTERNAL nodes"] --> Leaf["findInLeaf(page, key)"]
  Leaf --> Full{"cellCount < leafCapacity?"}
  Full -- "Yes" --> Ins["insertCell() in-place via copyWithin"]
  Full -- "No" --> IsRoot{"pageNo === this.root?"}
  IsRoot -- "Yes" --> Push["pushDownRoot(): copy root to new page;\nreset root as INTERNAL(count=0, link=moved)"]
  Push --> Split
  IsRoot -- "No" --> Split["splitLeaf(): keep = ceil((count + 1) / 2)\nleft keeps [0..keep-1], right gets [keep..end]"]
  Split --> Sep["insertSeparator(left, lastLeftKey, right)\n(recursively splits internal nodes at floor(total/2))"]
```

### Checkpointing and Clean Shutdown

```mermaid
sequenceDiagram
  autonumber
  participant Caller
  participant Pager
  participant DBFile as <name>.db
  participant WAL as <name>.db-wal

  Note over Caller,WAL: Checkpoint (auto at pageRecords > 1000, on open recovery, or on close)
  Pager->>Pager: assert !inTransaction
  opt unflushed.size > 0
    Pager->>DBFile: writeFully() each unflushed page sorted by pageNo
    Pager->>DBFile: fs.fsyncSync(dbFd)  (MUST precede WAL truncate)
  end
  opt wal.byteLength > 0
    Pager->>WAL: wal.truncate() -> ftruncateSync(0) + fsyncSync(walFd)
  end
  Pager->>Pager: unflushed.clear()

  Note over Caller,WAL: db.close() / .exit
  Caller->>Pager: close()
  opt inTransaction
    Pager->>Pager: rollback() (discard uncommitted work)
  end
  Pager->>Pager: checkpoint()
  Pager->>WAL: fs.closeSync(walFd)
  Pager->>DBFile: fs.closeSync(dbFd)
```

---

## Binary Formats and Keys

<img src="docs/assets/storage-layout.svg" alt="NanoDB exact byte-level binary storage, B+ tree, WAL, catalog, row, and key layouts" width="100%" />

All multi-byte integers are **big-endian (BE)**. New files carry the signature **`NANODB01`**. Files written by earlier versions carry `MINIDB01`; their layout is identical, so they still open and keep that signature.

### Database File Header (Page 0)

| Offset | Size | Type | Field | Initial / Constraint |
| --- | ---: | --- | --- | --- |
| `0..7` | 8 B | `latin1` | `magic` | `'NANODB01'`, or `'MINIDB01'` in files from earlier versions |
| `8..11` | 4 B | `uint32 BE` | `page_size` | Must equal `4096` |
| `12..15` | 4 B | `uint32 BE` | `page_count` | Starts at `1`; incremented by `allocate()` |
| `16..19` | 4 B | `uint32 BE` | `catalog_root` | Starts at `0`; assigned page 1 on first open |
| `20..4095` | 4,076 B | zeroed | reserved | Zero-filled |

### B+ Tree Page Layout

Both `LEAF` (`type = 1`) and `INTERNAL` (`type = 2`) pages share a **10-byte header**, leaving **4,086 usable bytes**:

| Offset | Size | Type | Field |
| --- | ---: | --- | --- |
| `0` | 1 B | `uint8` | `type` (`1` = `LEAF`, `2` = `INTERNAL`) |
| `1` | 1 B | `uint8` | `is_root` (`1` if root, `0` otherwise) |
| `2..5` | 4 B | `uint32 BE` | `cell_count` |
| `6..9` | 4 B | `uint32 BE` | `link` (`next_leaf` on leaves, `right_child` on internal nodes; `0` = none) |
| `10..4095` | 4,086 B | cells[] | Leaf: `[uint64 BE key][value: V B]`; Internal: `[uint32 BE leftChild][uint64 BE upperKey]` (`12 B`) |

**Derived capacities:**
- **Internal nodes:** `floor(4086 / 12) = 340` keys (`341` children).
- **Index leaves (`V = 0`):** `floor(4086 / 8) = 510` entries per leaf.
- **Catalog leaves (`V = 704`):** `floor(4086 / 712) = 5` definitions per leaf.
- **Max-row table leaves (`V = 1354`):** `floor(4086 / 1362) = 3` rows per leaf.

### Write-Ahead Log Frame Format

Each committed transaction with modified/new pages writes one atomic sequence to `<name>.db-wal` (read-only transactions write nothing):

| Record | Constant | Total Size | Fields |
| --- | :---: | ---: | --- |
| `BEGIN` | `RECORD_BEGIN = 1` | **9 B** | `type (1 B)` + `txid (uint64 BE, 8 B)` |
| `PAGE` × N | `RECORD_PAGE = 2` | **4,109 B** each | `type (1 B)` + `txid (uint64 BE, 8 B)` + `pageNo (uint32 BE, 4 B)` + `data (4,096 B)` |
| `COMMIT` | `RECORD_COMMIT = 3` | **13 B** | `type (1 B)` + `txid (uint64 BE, 8 B)` + `crc32 (uint32 BE, 4 B)` |

- Modified existing pages are compared against their before-image via `!data.equals(before)` — unchanged pages are skipped!
- Changed pages are sorted ascending by `pageNo`, followed by newly allocated pages (`firstNewPage .. pageCount - 1`).
- `zlib.crc32` covers every byte from `BEGIN` byte `0` through the `txid` field of `COMMIT` (excluding the trailing 4-byte checksum itself).
- `parseWal()` stops at the **first** truncated, mismatched `txid`, unknown record type, or bad CRC-32 transaction.

### Catalog Row, Table Row, and Key Encodings

- **Catalog row (`CATALOG_ROW_SIZE = 704` bytes):**
  - Common prefix (`70 B`): `kind (1 B: 1=table, 2=index)` | `nameLen (1 B)` | `name UTF-8 (64 B)` | `root (4 B BE)`.
  - Table (`680 B` used, `24 B` padded): `colCount (1 B)` | `pkPos (1 B)` | `16 × [nameLen (1 B) + name (32 B) + type (1 B: 1=INT, 2=TEXT) + size (4 B BE)]` (`38 B` per column).
  - Index (`75 B` used, `629 B` padded): `tableId (4 B BE)` | `colPos (1 B)`.
- **Table data row (`src/exec/row.ts`):** fixed-size in schema order. `INT` = `4 B` signed `int32 BE`. `TEXT(n)` = `4 B` `uint32 BE` byte length + `n B` UTF-8 slot (zero-padded).
- **64-bit B+ tree keys (`src/btree/keys.ts`):**
  - `encodeInt(v) = ((v >>> 0) ^ 0x80000000) >>> 0` (maps `INT_MIN → 0x00000000`, `0 → 0x80000000`, `INT_MAX → 0xffffffff`).
  - `tableKey(pk) = BigInt(encodeInt(pk))` (upper 32 bits are `0`).
  - `columnKey(v)` = `encodeInt(v)` for `INT`, or 32-bit **FNV-1a** (`offset = 0x811c9dc5`, `prime = 0x01000193`) of UTF-8 bytes for `TEXT`.
  - `indexKey(colKey, pk) = (BigInt(colKey) << 32n) | BigInt(encodeInt(pk))`.
  - Text ordering in `WHERE` comparisons uses `Buffer.compare(Buffer.from(a), Buffer.from(b))` (UTF-8 bytes, **not** JS UTF-16 code units).

---

## Errors and Status Reference

NanoDB uses two error classes: **`SqlError`** (user-facing syntax, semantic, or limit errors carrying 1-based `{ line, column }`) and standard **`Error`** (runtime, transaction, storage, corruption, and CLI usage errors).

| Category | Exact Error Message Pattern | Raised In |
| --- | --- | --- |
| **Lexical (`SqlError`)** | `malformed number`, `unterminated string`, `unexpected character "..."` | `src/sql/tokenizer.ts` |
| **Syntax (`SqlError`)** | `expected <X>, found <Y>`, `a table can have only one primary key`, `missing PRIMARY KEY (column)`, `TEXT length must be at least 1`, `condition is nested too deeply`, `integer is out of the INT range` | `src/sql/parser.ts` |
| **Semantic (`SqlError`)** | `no such table: <name>`, `<name> is an index, not a table`, `no such column: <table>.<col>`, `name is longer than 64 bytes`, `<kind> <name> already exists`, `duplicate column: <col>`, `column <col> is <T1>, but the value is <T2>`, `value is too long for <col> TEXT(<n>): <m> bytes`, `cannot compare <T1> with <T2>`, `cannot update primary key <col>`, `expected <n> values, found <m>`, `missing a value for column <col> (there is no NULL)`, `column name is longer than 32 bytes`, `a table can have at most 16 columns`, `rows would be <n> bytes; the maximum is 1354`, `the primary key must be an INT column`, `the primary key does not need an index` | `src/exec/typecheck.ts` |
| **Runtime (`Error`)** | `duplicate primary key: <table>.<pk> = <val>`, `no transaction is active`, `a transaction is already active`, `cannot checkpoint during a transaction`, `no such table: <name>` | `src/exec/executor.ts`, `database.ts`, `pager.ts` |
| **META / REPL (`Error`)** | `usage: <usage>`, `unknown command <cmd>; try .help` | `src/repl/meta.ts` |
| **Storage / WAL (`Error`)** | `<wal> exists but <db> is missing or empty; ...`, `<path> is not a NanoDB database`, `<path> has unsupported page size <n>`, `<path> is corrupted: size <n> is not a multiple of 4096`, `<path> is corrupted: expected <n> pages, found <m>`, `the write-ahead log is damaged after an earlier write failure; reopen the database` | `src/storage/pager.ts`, `src/txn/wal.ts` |
| **Corruption (`Error`)** | `unknown node type <n>`, `index <name> has no table`, `catalog entry <id> has unknown kind <n>`, `index <name> already has / has no entry for key <pk>`, `index <name> refers to missing row <pk>`, `invalid tree at page <n>: <problem>` | `src/btree/`, `src/catalog/`, `src/exec/` |

---

## State Management and Concurrency

- **Single-process, single-connection synchronous model:** All I/O is synchronous (`readSync`, `writeSync`, `fsyncSync`, `ftruncateSync`, `renameSync`). There is **no file locking**, no mutexes, and no multi-writer coordination — opening the same `.db` file twice concurrently can corrupt it.
- **Unbounded page cache:** `Pager.cache` (`Map<number, Buffer>`) caches every loaded or allocated page and never evicts during the lifetime of the `Database` instance.
- **Catalog cache coherence:** `Catalog.objects` mirrors the catalog B+ tree in memory. Every `rollback()` or `rollbackStatement()` **must** call `catalog.reload()` to discard stale table/index definitions (enforced by `Executor`).
- **Two-level `UndoFrame` invariant:** `writable(pageNo)` copies the before-image into *both* active frames (`this.transaction` and `this.statement`) if `pageNo < frame.firstNewPage` and the page hasn't already been snapshotted in that frame. On `undo(frame)`, allocated pages (`>= firstNewPage`) are deleted from cache and saved before-images are copied back in place.
- **Cursor invalidation:** B+ tree `Cursor`s hold direct `Buffer` views into cached pages. Any mutation invalidates open cursors; `Executor.matchingRows()` avoids this by collecting rows before modifying the tree.

---

## Platform and OS Abstraction

- **Short read/write loops:** `writeFully()` and `readFully()` in `src/txn/wal.ts` loop until all requested bytes are transferred or EOF is reached, guarding against partial `fs.writeSync` / `fs.readSync` returns across POSIX and Windows.
- **Directory `fsync` portability:** `fsyncDirectoryOf(path)` in `src/storage/pager.ts` opens the parent directory and calls `fs.fsyncSync(fd)` on POSIX so `<name>.db-init` renames and WAL creation are durable across power loss. On Windows, where directories cannot be opened with `'r'`, the catch block returns silently.
- **UTF-8 sanitization & ordering:** `tokenize()` calls `input.toWellFormed()` so lone UTF-16 surrogates cannot break UTF-8 encoding. String comparisons use `Buffer.compare(Buffer.from(a), Buffer.from(b))` for deterministic byte order instead of JavaScript's UTF-16 order.
- **Control-character escaping:** `formatTable()` escapes `\n`, `\t`, `\r`, and bytes `0x00–0x1f`, `0x7f–0x9f` as `\xHH` so row values cannot break ASCII table borders.

---

## Durability and Failure Matrix

| Scenario | Behavior | Durable Outcome |
| --- | --- | --- |
| Crash during `CREATE` (new DB) | Writes header to `<name>.db-init`, `fsyncSync`, then `renameSync` | Either no `<name>.db` or a complete 4,096 B `NANODB01` file |
| Existing `<name>.db-wal` with missing/empty `.db` | Throws immediately before modifying anything | Log preserved — never silently deleted |
| Foreign / non-NanoDB file opened | `verifyHeader()` fails *before* `new Wal()` | File and `.db-wal` untouched |
| Statement fails outside `BEGIN` | `rollback()` restores before-images & drops allocated pages; `catalog.reload()` | Zero trace left |
| Statement fails inside `BEGIN` | `rollbackStatement()` undoes only that statement; `catalog.reload()` | Prior writes intact; transaction stays open |
| `COMMIT` fails (`wal.append` throws) | WAL truncates torn bytes back to `this.size` + `fsyncSync` (or sets `broken = true` if truncate fails); executor rolls back entire tx | Whole tx rolled back; prior commits stay recoverable |
| Process killed (`SIGKILL`) after `COMMIT` returns | `wal.append()` already ran `fsyncSync(walFd)` before returning | Every acknowledged commit survives reopen |
| Torn / bit-flipped record in WAL | `parseWal()` stops at first invalid tx / bad IEEE CRC-32 | All prior intact commits replayed; damaged tail discarded |
| Crash mid-checkpoint | DB file synced *before* WAL is truncated | Reopen replays intact WAL idempotently & completes checkpoint |
| Auto-checkpoint fails after durable `COMMIT` | Error swallowed inside `commit()`; commit succeeded | Retried on next commit; `close()` surfaces persistent failure |
| Half-written last page in `.db` | Detected on open (`size % 4096 !== 0` or `size < pageCount * 4096`) | Repaired from WAL if logged, otherwise reported as corrupted |
| `db.close()` while transaction is open | Calls `rollback()`, then `checkpoint()`, then closes both fds | Uncommitted work discarded cleanly |

---

## Repository Module Map

| File | LOC | Role |
| --- | ---: | --- |
| `src/index.ts` | 24 | CLI argument parsing, TTY detection, DB lifecycle |
| `src/txn/wal.ts` | 158 | WAL record codec, `writeFully`/`readFully`, `parseWal`, `Wal` class |
| `src/storage/pager.ts` | 276 | `NANODB01` file creation, header verify, page cache, undo frames, checkpoint, recovery |
| `src/btree/node.ts` | 115 | 10 B header accessors, `lowerBound` binary search, cell insert/remove |
| `src/btree/keys.ts` | 33 | Sign-flip INT encoding, FNV-1a 32-bit hash, `tableKey`, `indexKey` |
| `src/btree/btree.ts` | 239 | `BTree` (`get`/`insert`/`update`/`delete`/`seek`/`scan`, splits, `pushDownRoot`) & `Cursor` |
| `src/btree/inspect.ts` | 71 | `dumpTree()` formatter & `checkTree()` structural invariant verifier |
| `src/catalog/schema.ts` | 60 | Limits (`MAX_COLUMNS`, `MAX_ROW_SIZE`, name limits), size helpers, `sameName` |
| `src/catalog/codec.ts` | 70 | Fixed `704 B` table/index catalog row encode/decode |
| `src/catalog/handles.ts` | 85 | `TableHandle` & `IndexHandle` wrappers around `BTree` |
| `src/catalog/catalog.ts` | 82 | In-memory catalog cache backed by page-0-rooted B+ tree |
| `src/sql/errors.ts` | 16 | `Position` and `SqlError` (1-based line/column) |
| `src/sql/ast.ts` | 102 | Statement, condition (flat `and`/`or`), and operand types |
| `src/sql/tokenizer.ts` | 65 | Regex-sticky lexer, 25 keywords, string unescaping, `toWellFormed()` |
| `src/sql/parser.ts` | 254 | LL(1) recursive-descent parser, `MAX_NESTING = 200`, `INT` bounds check |
| `src/sql/printer.ts` | 77 | Canonical AST → SQL printer (minimal round-trip parenthesization) |
| `src/exec/row.ts` | 27 | Fixed-size `INT` (`4 B`) & `TEXT(n)` (`4 + n B`) row encode/decode |
| `src/exec/condition.ts` | 45 | UTF-8 byte-wise comparison (`Buffer.compare`) & boolean evaluation |
| `src/exec/typecheck.ts` | 174 | Name resolution, type checks, size limits, duplicate/missing column guards |
| `src/exec/planner.ts` | 84 | `requiredTerms`, plan selector (`point`/`index`/`range`/`full`), `describePlan` |
| `src/exec/executor.ts` | 236 | Atomic execution, index maintenance, `EXPLAIN`, rollback coordination |
| `src/exec/database.ts` | 81 | Public `Database` class wiring `Pager`, `Catalog`, and `Executor` |
| `src/repl/table.ts` | 37 | ASCII grid renderer with control-character escaping & right-aligned `INT`s |
| `src/repl/meta.ts` | 47 | `.tables`, `.schema`, `.btree`, `.constants`, `.help` dispatcher |
| `src/repl/repl.ts` | 52 | `runLine()` & `startRepl()` loop with `nanodb>` / `nanodb*>` prompt |
| `bench/bench.ts` | 65 | 100,000-row insert batching, secondary index, and PK lookup benchmark |

**Total:** 25 source files (**2,510 LOC**), 16 test files (**1,386 LOC**), 1 benchmark file (**65 LOC**).

---

## Constants, Limits, and Validation Rules

| Constant | Value | File | Note |
| --- | ---: | --- | --- |
| `MAGIC` | `'NANODB01'` | `src/storage/pager.ts` | 8-byte latin1 file header signature |
| `LEGACY_MAGIC` | `'MINIDB01'` | `src/storage/pager.ts` | Signature of earlier versions, still accepted on open |
| `PAGE_SIZE` | `4096` | `src/txn/wal.ts` | Bytes per database/WAL page |
| `NODE_HEADER_SIZE` | `10` | `src/btree/node.ts` | Leaves `4,086 B` usable per page |
| `INTERNAL_CELL_SIZE` | `12` | `src/btree/node.ts` | `4 B` child + `8 B` key |
| `INTERNAL_CAPACITY` | `340` | `src/btree/node.ts` | `floor(4086 / 12)` keys (`341` children) |
| `leafCapacity(0)` | `510` | `src/btree/node.ts` | Secondary index entries per leaf |
| `CATALOG_ROW_SIZE` | `704` | `src/catalog/codec.ts` | Fixed catalog row (`5` entries/leaf) |
| `MAX_COLUMNS` | `16` | `src/catalog/schema.ts` | Columns per table |
| `MAX_NAME_BYTES` | `64` | `src/catalog/schema.ts` | Max UTF-8 bytes for table or index name |
| `MAX_COLUMN_NAME_BYTES` | `32` | `src/catalog/schema.ts` | Max UTF-8 bytes for column name |
| `MAX_ROW_SIZE` | `1354` | `src/catalog/schema.ts` | Largest row keeping 3 rows per leaf |
| `DEFAULT_TEXT_SIZE` | `255` | `src/sql/parser.ts` | Used when `TEXT` omits `(n)` |
| `MAX_NESTING` | `200` | `src/sql/parser.ts` | Max recursive condition nesting depth |
| `INT` range | `-2147483648..2147483647` | `src/sql/parser.ts` | Signed 32-bit integer |
| `BEGIN_SIZE` | `9` | `src/txn/wal.ts` | `1 + 8` bytes |
| `PAGE_RECORD_SIZE` | `4109` | `src/txn/wal.ts` | `1 + 8 + 4 + 4096` bytes |
| `COMMIT_SIZE` | `13` | `src/txn/wal.ts` | `1 + 8 + 4` bytes |
| `CHECKPOINT_THRESHOLD` | `1000` | `src/storage/pager.ts` | WAL `PAGE` records triggering checkpoint |
| `FNV-1a` offset / prime | `0x811c9dc5` / `0x01000193` | `src/btree/keys.ts` | 32-bit hash for `TEXT` index prefixes |

---

## Editable Architecture Sources

Editable [Eraser.io](https://app.eraser.io) DSL sources live in [`docs/architecture/`](docs/architecture/README.md):

- [`docs/architecture/nanodb-architecture.eraser`](docs/architecture/nanodb-architecture.eraser) — full 7-layer architecture diagram matching `test/architecture.test.ts`
- [`docs/architecture/nanodb-workflows.eraser`](docs/architecture/nanodb-workflows.eraser) — sequence flows for open/recovery, queries, atomic writes/rollback, and shutdown
- [`docs/assets/hero-banner.svg`](docs/assets/hero-banner.svg), [`docs/assets/architecture-flow.svg`](docs/assets/architecture-flow.svg), [`docs/assets/storage-layout.svg`](docs/assets/storage-layout.svg) — pure animated dark-theme SVGs (zero `<script>`)

---

## Benchmarks

Measured with `npm run bench` (`bench/bench.ts`) on **Node.js `v26.13.0`**, **Darwin arm64 (Apple M5)** — 100,000 rows, 1,000 groups (100 matching rows per secondary lookup), 500 auto-committed inserts:

| Operation | Avg Latency | Throughput | Comparison |
| --- | ---: | ---: | --- |
| Batched insert (before `COMMIT`, 100k rows) | `0.0021 ms` | `487,104 / s` | **1,687× faster** than auto-commit (`COMMIT` included) |
| Auto-committed insert (500 rows, 1 `fsync` each) | `3.8578 ms` | `259 / s` | Baseline |
| `INT` full scan (100k rows, 100 hits) | `18.1594 ms` | `55 / s` | Baseline |
| `TEXT` full scan (100k rows, 100 hits) | `13.8733 ms` | `72 / s` | Baseline |
| Creating secondary indexes (avg of `INT` & `TEXT`) | `85.3150 ms` | `12 / s` | One-time backfill over 100k rows |
| `INT` indexed lookup (100k rows, 100 hits) | `0.0636 ms` | `15,714 / s` | **285× faster** than full scan |
| `TEXT` indexed lookup (100k rows, 100 hits) | `0.0613 ms` | `16,319 / s` | **226× faster** than full scan |
| Primary key point lookup (100k rows, 1 hit) | `0.0019 ms` | `522,787 / s` | Direct B+ tree `get()` |

*Exact numbers depend on OS filesystem `fsync` latency and hardware.*

---

## Test Suite and CI

Run `npm test` (executes `tsc && node --test "dist/test/*.test.js"`). Latest run: **77 / 77 passing**, **0 failing**, **0 skipped** (`4.38 s`).

| Test File | Tests | What It Verifies |
| --- | ---: | --- |
| `test/architecture.test.ts` | 1 | Layer import boundaries & 3 built-in module whitelist |
| `test/btree.test.ts` | 11 | Capacities, CRUD, `ceil((cap+1)/2)` leaf splits, internal promotion, deep trees, full-range `uint64` keys, fuzz vs `Map` |
| `test/catalog.test.ts` | 3 | Max definitions fit in `704 B`, persistence & rollback reload, scan clamping outside `INT` |
| `test/crash.test.ts` | 4 | Byte-by-byte WAL truncate & bit-flip fuzzing, crash at every checkpoint write, `fsync` order, `SIGKILL` (`kill -9`) recovery |
| `test/indexes.test.ts` | 4 | Hash-collision safety, backfill on create, updating indexed column mid-query, random mutations & rollbacks |
| `test/keys.test.ts` | 3 | Signed→unsigned order preservation, published FNV-1a vectors (`""`, `"a"`, `"foobar"`), composite index sorting |
| `test/pager.test.ts` | 12 | `NANODB01` header, opening `MINIDB01` files, persistence, undo/drop rollback, statement undo, read-only tx, checkpoint threshold, failed log write, foreign file rejection, torn last page repair |
| `test/parser.test.ts` | 6 | `AST -> SQL -> AST` round-trips, precedence, random conditions, error positions, `MAX_NESTING = 200`, mutated input fuzzing |
| `test/planner.test.ts` | 4 | Priority selection, `EXPLAIN` side-effect freedom, edge/contradiction ranges, 5,000 random conditions agreeing with full scan & independent evaluator |
| `test/repl.test.ts` | 4 | Table alignment & control-char escaping, meta commands, piped script + `.exit`, unopenable DB reporting |
| `test/row.test.ts` | 3 | Row byte layout, round-trip, UTF-8 byte order vs UTF-16 |
| `test/statements.test.ts` | 5 | CRUD, persistence, drop+recreate, positional error rejection, `1,354 B` max row storage |
| `test/tokenizer.test.ts` | 8 | Case sensitivity, longest-match operators, doubled-quote strings, line/col tracking, malformed/unterminated/emoji rejections |
| `test/transactions.test.ts` | 6 | Rollback of rows & DDL, invalid state errors, close discards open tx, write-fault injection outside & inside `BEGIN`, failed `COMMIT` rollback |
| `test/wal.test.ts` | 3 | Record byte layout, stop at first damaged tx, failed append truncation |
| **Total (15 suites)** | **77** | **77 passing · 0 failing · 0 skipped** (`test/helpers.ts` provides shared temp DB, fault injection & seeded RNG utilities) |

**CI Status:** This repository does not currently contain a `.github/workflows/` CI configuration. Tests are executed locally with `npm test`.

---

## Intentional Limitations

- **Single process only:** No file locking — opening the same database concurrently can corrupt it.
- **Unbounded page cache:** Every page read or allocated stays in `Pager.cache` until `close()`.
- **No page reclamation:** Dropping a table or deleting rows never shrinks `<name>.db` or merges B+ tree nodes.
- **Minimal SQL subset:** No `NULL`, `JOIN`, `ORDER BY`, `GROUP BY`, aggregates, subqueries, multi-column primary keys, or updating the primary key.
- **Fixed schema caps:** Max `16` columns per table, `1,354 B` per row, `64 B` table/index names, `32 B` column names, single-line statements in the REPL.
- **Hashed `TEXT` indexes:** Secondary indexes support equality (`=`) only; range scans apply only to the `INT` primary key.
