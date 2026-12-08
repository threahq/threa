---
name: add-migration
description: Create a new database migration with timestamp-based naming. Use when adding schema changes.
---

# Add Database Migration

1. Name the file `$(date +%Y%m%d%H%M%S)_lowercase_description.sql`. Threa's tables go in `apps/backend/src/db/migrations/`; memory-engine tables go in `packages/memory/migrations/`. Both directories run as one set sorted by basename (`THREA_MIGRATION_DIRS`), so the timestamp alone decides order across them. `packages/backend-common/migrations` is not a Threa migration set.
2. One logical change per file. Each file runs as a single query, so a failure leaves nothing applied.
3. Migrations run at backend boot (`runMigrations`); start the backend or the integration tests to apply. There are no down migrations: undo with a new migration.
4. Run `bun run check:migrations` before pushing. It enforces INV-1, INV-3, INV-67 and INV-17 (append-only: never edit or delete a file that exists on `origin/main`). CI's shallow checkout skips the append-only check, so this local run is the only one that catches it.
