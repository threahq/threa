import { describe, expect, test } from "bun:test"
import { ephemeralSocketEvents } from "./socket-events"

describe("ephemeralSocketEvents", () => {
  test("should reject an outbox event name at compile time", () => {
    // @ts-expect-error -- agent_session:completed is delivered through the outbox, so it is never ephemeral
    const names = ephemeralSocketEvents(["sync:heartbeat", "agent_session:completed"])

    expect(names).toEqual(["sync:heartbeat", "agent_session:completed"])
  })
})
