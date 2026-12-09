import { describe, expect, it } from "bun:test"
import type { OutboxEvent } from "../../lib/outbox"
import { PushNotificationHandler } from "./outbox-handler"
import type { PushService } from "./service"

class TestablePushNotificationHandler extends PushNotificationHandler {
  run(event: OutboxEvent): Promise<void> {
    return this.processEvent(event)
  }
}

describe("PushNotificationHandler", () => {
  it("should plan no push when the event is stream:read or stream:read_all", async () => {
    const touched: string[] = []
    const pushService = new Proxy({} as PushService, {
      get: (_target, property) => {
        touched.push(String(property))
        return async () => {}
      },
    })
    const handler = new TestablePushNotificationHandler({ pool: {} as any, pushService })

    for (const eventType of ["stream:read", "stream:read_all"]) {
      await handler.run({
        id: 1n,
        eventType,
        payload: { workspaceId: "ws_test", authorId: "usr_reader", streamId: "stream_test" },
        createdAt: new Date(),
      } as unknown as OutboxEvent)
    }

    expect({ touched }).toEqual({ touched: [] })
  })
})
