import { describe, expect, it, mock } from "bun:test"
import type { Request, Response } from "express"
import { createPushHandlers } from "./handlers"
import type { PushService } from "./service"

describe("createPushHandlers.subscribe", () => {
  it("should reject an endpoint when its host is bracketed IPv6 loopback or private", async () => {
    const subscribe = mock(async () => ({ id: "push_1" }))
    const handlers = createPushHandlers({
      pushService: { isEnabled: () => true, subscribe } as unknown as PushService,
    })
    const res = { json: mock(() => res) } as unknown as Response
    const endpoints = ["https://[::1]/push", "https://[::]/push", "https://[fd00::1]/push", "https://[fe80::1]/push"]

    const statuses = await Promise.all(
      endpoints.map((endpoint) =>
        handlers
          .subscribe(
            {
              user: { id: "usr_1" },
              workspaceId: "ws_1",
              body: { endpoint, p256dh: "p256dh", auth: "auth", deviceKey: "device_1" },
            } as unknown as Request,
            res
          )
          .then(
            () => "accepted",
            (error: { status?: number }) => error.status
          )
      )
    )

    expect({ statuses, subscribed: subscribe.mock.calls.length }).toEqual({
      statuses: [400, 400, 400, 400],
      subscribed: 0,
    })
  })
})
