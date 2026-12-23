# NanoDB

A small relational database in the style of SQLite, written from scratch in TypeScript. It stores tables and
indexes in B+ trees inside a single file, plans queries, and survives crashes with a write-ahead log. It has no
runtime dependencies.

## Run it

Requires Node.js 22.2 or later.

```sh
npm install            # TypeScript and typings, for development only
npm start -- shop      # opens shop.db, creating it if needed
npm test
npm run bench
```

After a build, `node dist/src/index.js shop` works too, and reads a script from standard input if it is piped.

```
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

Type `.help` for the supported SQL and the meta commands. The prompt shows a `*` while a transaction is open.

## Architecture

Each layer imports only the ones below it, which `test/architecture.test.ts` enforces.

| Directory      | Responsibility                                                            |
| -------------- | ------------------------------------------------------------------------- |
| `src/repl`     | Prompt, meta commands, ASCII tables                                       |
| `src/exec`     | Type-checker, planner, executor, row encoding, keeping indexes in step    |
| `src/sql`      | Tokenizer, recursive-descent parser, syntax tree, SQL printer             |
| `src/catalog`  | Table and index definitions, stored in a B+ tree and cached               |
| `src/btree`    | B+ trees: page layout, splits, cursors, key encoding                      |
| `src/storage`  | Pager: page cache, before-images, commit, rollback, checkpoint, recovery  |
| `src/txn`      | Write-ahead log: record format, append, fsync, replay                     |

Two exceptions: the executor calls the pager directly to begin, commit and roll back, and `Database` in `src/exec`
creates the pager and the catalog.

## Behavior worth knowing

- **A failed statement inside a transaction** undoes only itself. The transaction stays open, as in SQLite.
- **A failed `COMMIT`**, for example on a full disk, rolls the whole transaction back.
- **Plans only find candidates.** The full `WHERE` clause is checked again on every row, which is also what makes
  indexes on hashed `TEXT` values safe.
- **The file signature is `MINIDB01`**, as the file format specifies, although the project is called NanoDB.
- **A log without its database file** is an error rather than being deleted, as it may hold committed data.

## Limits

- One process at a time. There is no file locking, so opening a database twice can corrupt it.
- The page cache never evicts, so every page that has been read stays in memory.
- Pages are never freed. Dropping a table or deleting rows does not shrink the file.
- No `NULL`, joins, sorting or aggregates.
- 16 columns per table and 1354 bytes per row.
