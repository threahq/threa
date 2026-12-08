/**
 * Mints a workspace and its integration key for one source, named by the integration that will hold the key.
 * Run after the service has booted once (it migrates).
 * Usage: DATABASE_URL=… bun run setup:workspace --source slack
 */
import { parseArgs } from "node:util"
import { KeyService } from "../src/auth/key-service"
import { withDatabase } from "./with-database"

const { values } = parseArgs({ options: { source: { type: "string" } }, strict: true })
const source = values.source
if (!source) throw new Error("--source is required")

await withDatabase(async (pool) => {
  const { workspaceId, integrationKey } = await new KeyService({ pool }).createWorkspace({ source })
  console.log(`MEMORY_WORKSPACE_ID=${workspaceId}`)
  console.log(`MEMORY_INTEGRATION_KEY=${integrationKey}`)
})
