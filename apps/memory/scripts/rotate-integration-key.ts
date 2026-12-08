/**
 * Revokes a workspace's integration key for one source and mints its replacement in one transaction.
 * Usage: DATABASE_URL=… bun run rotate:integration-key --workspace ws_… --source slack
 */
import { parseArgs } from "node:util"
import { KeyService } from "../src/auth/key-service"
import { withDatabase } from "./with-database"

const { values } = parseArgs({
  options: { workspace: { type: "string" }, source: { type: "string" } },
  strict: true,
})
const { workspace, source } = values
if (!workspace || !source) throw new Error("--workspace and --source are required")

await withDatabase(async (pool) => {
  const { integrationKey } = await new KeyService({ pool }).rotateIntegrationKey({ workspaceId: workspace, source })
  console.log(`MEMORY_INTEGRATION_KEY=${integrationKey}`)
})
