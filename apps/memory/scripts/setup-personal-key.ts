/**
 * Mints a personal key for an ingested user, named by `usr_` id or `<source>:<external user id>`.
 * Usage: DATABASE_URL=… bun run setup:personal-key --workspace ws_… --user slack:U…
 */
import { parseArgs } from "node:util"
import { KeyService } from "../src/auth/key-service"
import { withDatabase } from "./with-database"

const { values } = parseArgs({
  options: { workspace: { type: "string" }, user: { type: "string" } },
  strict: true,
})
const { workspace, user } = values
if (!workspace || !user) throw new Error("--workspace and --user are required")

await withDatabase(async (pool) => {
  const { userId, personalKey } = await new KeyService({ pool }).createPersonalKey({
    workspaceId: workspace,
    user,
    createdVia: "setup",
  })
  console.log(`MEMORY_USER_ID=${userId}`)
  console.log(`MEMORY_PERSONAL_KEY=${personalKey}`)
})
