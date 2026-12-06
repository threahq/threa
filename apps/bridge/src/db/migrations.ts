import path from "node:path"
import { PLATFORM_MIGRATIONS_DIR } from "@threahq/backend-common"

const BRIDGE_MIGRATIONS_DIR = path.join(import.meta.dirname, "migrations")

export const BRIDGE_MIGRATION_DIRS = [PLATFORM_MIGRATIONS_DIR, BRIDGE_MIGRATIONS_DIR] as const
