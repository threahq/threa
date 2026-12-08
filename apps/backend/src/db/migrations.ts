import { Pool } from "pg"
import path from "path"
import { runMigrations as runMigrationsBase, createMigrator as createMigratorBase } from "@threahq/backend-common"
import { MEMORY_MIGRATIONS_DIR } from "@threahq/memory"

export const BACKEND_MIGRATIONS_DIR = path.join(import.meta.dirname, "migrations")

/**
 * Threa's schema: its own migrations and memory's, run as one set sorted by basename, not directory by directory.
 * Memory's baseline sorts after the legacy set by filename and is a no-op on the tables the legacy set already built.
 */
export const THREA_MIGRATION_DIRS = [BACKEND_MIGRATIONS_DIR, MEMORY_MIGRATIONS_DIR] as const

export function createMigrator(pool: Pool) {
  return createMigratorBase(pool, THREA_MIGRATION_DIRS)
}

export async function runMigrations(pool: Pool): Promise<void> {
  return runMigrationsBase(pool, THREA_MIGRATION_DIRS)
}
