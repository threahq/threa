import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import { StreamTypes } from "@threahq/types"
import { StreamPoliciesRepository } from "../../src/features/streams"
import { streamId, workspaceId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"

describe("stream tool policy", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should read a thread's policy from its root scratchpad when the thread has no row of its own", async () => {
    const ws = workspaceId()
    const root = streamId()
    const aside = streamId()
    await StreamPoliciesRepository.setToolPolicy(pool, ws, root, ["web"])
    await StreamPoliciesRepository.setToolPolicy(pool, ws, aside, ["workspace"])

    expect({
      root: await StreamPoliciesRepository.getToolPolicy(pool, ws, {
        id: root,
        type: StreamTypes.SCRATCHPAD,
        rootStreamId: null,
      }),
      thread: await StreamPoliciesRepository.getToolPolicy(pool, ws, {
        id: streamId(),
        type: StreamTypes.THREAD,
        rootStreamId: root,
      }),
      aside: await StreamPoliciesRepository.getToolPolicy(pool, ws, {
        id: aside,
        type: StreamTypes.ASIDE,
        rootStreamId: root,
      }),
    }).toEqual({ root: ["web"], thread: ["web"], aside: ["workspace"] })
  })
})
