/**
 * Mints a workspace and its integration key for one source, named by the integration that will hold the key.
 * Run after the service has booted once (it migrates).
 * Usage: DATABASE_URL=… bun run setup:workspace --source slack
 */
import { parseArgs } from "node:util"
import { createDatabasePool, HttpError } from "@threahq/backend-common"
import { KeyService } from "../src/auth/key-service"

const { values } = parseArgs({ options: { source: { type: "string" } }, strict: true })
if (!values.source) throw new Error("--source is required")
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error("DATABASE_URL is required")

const pool = createDatabasePool(databaseUrl, { max: 1 })
try {
  const { workspaceId, integrationKey } = await new KeyService({ pool }).createWorkspace({ source: values.source })
  console.log(`MEMORY_WORKSPACE_ID=${workspaceId}`)
  console.log(`MEMORY_INTEGRATION_KEY=${integrationKey}`)
} catch (error) {
  if (!(error instanceof HttpError)) throw error
  console.error(error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
