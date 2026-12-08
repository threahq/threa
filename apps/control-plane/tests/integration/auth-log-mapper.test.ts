import { describe, expect, test } from "bun:test"
import type { WorkosEvent } from "@threahq/backend-common"
import { mapWorkosEventToAuthLogRow } from "../../src/features/auth-log"

function event(partial: { id: string; event: string; createdAt?: string; data: Record<string, unknown> }): WorkosEvent {
  return {
    id: partial.id,
    event: partial.event,
    createdAt: partial.createdAt ?? "2026-07-18T10:00:00.000Z",
    context: undefined,
    data: partial.data,
  } as unknown as WorkosEvent
}

describe("mapWorkosEventToAuthLogRow", () => {
  test("authentication.password_failed → denied, extracts identity, content-free detail", () => {
    const row = mapWorkosEventToAuthLogRow(
      event({
        id: "event_pw_failed",
        event: "authentication.password_failed",
        data: {
          email: "alice@example.com",
          userId: "user_alice",
          ipAddress: "203.0.113.9",
          userAgent: "Mozilla/5.0",
          type: "password",
          status: "failed",
          error: { code: "invalid_credentials", message: "wrong password for alice" },
        },
      })
    )

    expect(row).toEqual({
      occurredAt: new Date("2026-07-18T10:00:00.000Z"),
      workosEventId: "event_pw_failed",
      eventType: "authentication.password_failed",
      workosUserId: "user_alice",
      email: "alice@example.com",
      organizationId: null,
      impersonatorEmail: null,
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0",
      outcome: "denied",
      detail: { type: "password", status: "failed", errorCode: "invalid_credentials" },
    })
    // The free-text error message is content and must never be persisted.
    expect(JSON.stringify(row.detail)).not.toContain("wrong password")
  })
})
