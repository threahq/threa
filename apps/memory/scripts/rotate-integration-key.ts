/**
 * Revokes a workspace's integration key for one source and mints its replacement in one transaction.
 * Usage: DATABASE_URL=… bun run rotate:integration-key --workspace ws_… --source slack
 */
import { parseArgs } from "node:util"
import { createDatabasePool } from "@threahq/backend-common"
import { KeyService } from "../src/auth/key-service"

const { values } = parseArgs({
  options: { workspace: { type: "string" }, source: { type: "string" } },
  strict: true,
})
if (!values.workspace || !values.source) throw new Error("--workspace and --source are required")
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error("DATABASE_URL is required")

const pool = createDatabasePool(databaseUrl, { max: 1 })
try {
  const { integrationKey } = await new KeyService({ pool }).rotateIntegrationKey({
    workspaceId: values.workspace,
    source: values.source,
  })
  console.log(`MEMORY_INTEGRATION_KEY=${integrationKey}`)
} finally {
  await pool.end()
}
