import path from "node:path"

/** The record contract tables for a host that is not Threa, passed to `runMigrations` with `PLATFORM_MIGRATIONS_DIR`. */
export const RECORD_MIGRATIONS_DIR = path.join(import.meta.dirname, "../migrations")
