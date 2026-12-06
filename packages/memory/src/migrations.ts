import path from "node:path"

/**
 * Memory's own tables. Every host runs it. Threa's migrator sorts both directories together by basename, so the
 * baseline runs after Threa's legacy set only because its filename sorts after theirs; on Threa's schema it changes
 * nothing.
 */
export const MEMORY_MIGRATIONS_DIR = path.join(import.meta.dirname, "../migrations")
