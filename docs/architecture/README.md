# NanoDB Architecture Sources

This directory contains editable [Eraser.io](https://app.eraser.io) DSL diagrams alongside the repository's visual documentation assets.

## Files

| File | Description |
| --- | --- |
| [`nanodb-architecture.eraser`](nanodb-architecture.eraser) | Full 7-layer architecture matching the import rules enforced by `test/architecture.test.ts`, including the executor/database pager shortcuts. |
| [`nanodb-workflows.eraser`](nanodb-workflows.eraser) | Sequence flows for startup & WAL recovery, query execution & planning, autocommit vs. in-transaction statement rollback, and clean shutdown. |

## How to Import & Edit in Eraser.io

1. Open [app.eraser.io](https://app.eraser.io) and create a new canvas.
2. Click **+** → **Diagram as Code** (or press `/` and search for *Architecture Diagram* / *Sequence Diagram*).
3. Paste the contents of `nanodb-architecture.eraser` (Architecture Diagram) or `nanodb-workflows.eraser` (Sequence Diagram).
4. Customize layout, export PNG/SVG, or re-save the `.eraser` text back here after architecture changes.

## Related Visual Documentation

- **Animated Dark-Theme SVGs:**
  - [`../assets/hero-banner.svg`](../assets/hero-banner.svg) — project overview & live query/durability pipeline
  - [`../assets/architecture-flow.svg`](../assets/architecture-flow.svg) — layered system diagram with animated read/write/checkpoint paths
  - [`../assets/storage-layout.svg`](../assets/storage-layout.svg) — byte-exact Header, B+ Tree, WAL, Catalog, Row, and Key layouts
- **Interactive Offline Presentation:**
  - [`../presentation/index.html`](../presentation/index.html) — self-contained 8-slide interactive walkthrough & simulators (zero external CDNs, open directly in any browser)
- **Full Documentation:**
  - [`../../README.md`](../../README.md) — complete reference, Mermaid diagrams, benchmarks, limits, and test suite breakdown
