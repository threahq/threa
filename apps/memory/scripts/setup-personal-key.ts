/**
 * Mints a personal key for an ingested user, named by `usr_` id or `<source>:<external user id>`.
 * Usage: DATABASE_URL=… bun run setup:personal-key --workspace ws_… --user slack:U…
 */
import { parseArgs } from "node:util"
import { createDatabasePool } from "@threahq/backend-common"
import { KeyService } from "../src/auth/key-service"

const { values } = parseArgs({
  options: { workspace: { type: "string" }, user: { type: "string" } },
  strict: true,
})
if (!values.workspace || !values.user) throw new Error("--workspace and --user are required")
const databaseUrl = process.env.DATABASE_URL
if (!databaseUrl) throw new Error("DATABASE_URL is required")

const pool = createDatabasePool(databaseUrl, { max: 1 })
try {
  const { userId, personalKey } = await new KeyService({ pool }).createPersonalKey({
    workspaceId: values.workspace,
    user: values.user,
    createdVia: "setup",
  })
  console.log(`MEMORY_USER_ID=${userId}`)
  console.log(`MEMORY_PERSONAL_KEY=${personalKey}`)
} finally {
  await pool.end()
}
