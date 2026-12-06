import path from "node:path"
import { PLATFORM_MIGRATIONS_DIR } from "@threahq/backend-common"
import { MEMORY_MIGRATIONS_DIR } from "@threahq/memory"
import { RECORD_MIGRATIONS_DIR } from "@threahq/record"

const SERVICE_MIGRATIONS_DIR = path.join(import.meta.dirname, "migrations")

export const MEMORY_SERVICE_MIGRATION_DIRS = [
  PLATFORM_MIGRATIONS_DIR,
  RECORD_MIGRATIONS_DIR,
  MEMORY_MIGRATIONS_DIR,
  SERVICE_MIGRATIONS_DIR,
] as const
