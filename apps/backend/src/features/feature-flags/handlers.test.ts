import { describe, expect, it, mock } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import { createFeatureFlagHandlers } from "./handlers"
import type { FeatureFlagService } from "./service"

describe("createFeatureFlagHandlers.sync", () => {
  it("should accept and store an unknown flag key and value when the control plane is ahead", async () => {
    const applySync = mock(async (_params: unknown) => {})
    const handlers = createFeatureFlagHandlers({
      featureFlagService: { applySync } as unknown as FeatureFlagService,
    })
    const res = {
      statusCode: 0,
      status(code: number) {
        this.statusCode = code
        return this
      },
      end() {
        return this
      },
    }
    const next = mock(() => {})
    const body = {
      workspaceId: "ws_1",
      subjectType: "workspace",
      subjectId: "ws_1",
      overrides: { flagFromTheFuture: "a-value-from-the-future" },
    }

    await handlers.sync({ body } as Request, res as unknown as Response, next as unknown as NextFunction)

    expect({ status: res.statusCode, applied: applySync.mock.calls, nextCalls: next.mock.calls.length }).toEqual({
      status: 204,
      applied: [[body]],
      nextCalls: 0,
    })
  })
})
