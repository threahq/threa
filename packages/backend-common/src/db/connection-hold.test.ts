import { afterEach, describe, expect, spyOn, test } from "bun:test"
import type { Pool, PoolClient } from "pg"
import { logger } from "../logger"
import { DisabledAnalyticsReporter } from "../posthog/reporter"
import { assertNoHeldConnection, HeldConnectionError } from "./connection-hold"
import { withClient, withTransaction } from "./index"

class FakePool {
  async connect(): Promise<PoolClient> {
    return {
      query: async () => ({ rows: [], rowCount: 0 }),
      release: () => {},
    } as unknown as PoolClient
  }
}

const pool = new FakePool() as unknown as Pool

function outcome(operation: string): string {
  try {
    assertNoHeldConnection(operation)
    return "allowed"
  } catch (error) {
    return error instanceof HeldConnectionError ? "refused" : "other error"
  }
}

describe("assertNoHeldConnection", () => {
  const originalNodeEnv = process.env.NODE_ENV

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv
  })

  test("refuses inside withClient, withTransaction and a nested savepoint, and allows outside and after release", async () => {
    let afterRelease: Promise<string> = Promise.resolve("never ran")

    const seen = {
      outside: outcome("ai.outside"),
      withClient: await withClient(pool, async () => outcome("ai.client")),
      nested: await withClient(pool, () => withClient(pool, async () => outcome("ai.nested"))),
      withTransaction: await withTransaction(pool, async () => outcome("ai.transaction")),
      savepoint: await withTransaction(pool, (client) => withTransaction(client, async () => outcome("ai.savepoint"))),
      afterReturn: await withClient(pool, async () => {
        afterRelease = new Promise((resolve) => setTimeout(() => resolve(outcome("ai.detached")), 5))
        return "released"
      }).then(() => outcome("ai.after")),
    }

    expect({ ...seen, detachedAfterRelease: await afterRelease }).toEqual({
      outside: "allowed",
      withClient: "refused",
      nested: "refused",
      withTransaction: "refused",
      savepoint: "refused",
      afterReturn: "allowed",
      detachedAfterRelease: "allowed",
    })
  })

  test("logs and counts in production instead of throwing", async () => {
    process.env.NODE_ENV = "production"
    const errorLog = spyOn(logger, "error").mockImplementation(() => {})
    const reporter = new DisabledAnalyticsReporter()
    const captureEvent = spyOn(reporter, "captureEvent")
    try {
      await withClient(pool, async () => assertNoHeldConnection("memo-classifier", reporter))

      expect(errorLog).toHaveBeenCalledTimes(1)
      expect(captureEvent.mock.calls).toEqual([
        [
          {
            distinctId: "service:held_connection",
            event: "held_connection_violation",
            properties: { operation: "memo-classifier", $process_person_profile: false },
          },
        ],
      ])
    } finally {
      errorLog.mockRestore()
    }
  })
})
