import { describe, expect, it } from "bun:test"
import { SESSION_EXPIRY_WINDOW_MS, type PushService } from "./service"
import { createPushSessionCleanup } from "./session-cleanup"

describe("createPushSessionCleanup", () => {
  it("should keep session rows for the whole push expiry window when no max age is given", async () => {
    let resolveMaxAge: (maxAgeMs: number) => void = () => {}
    const requestedMaxAge = new Promise<number>((resolve) => {
      resolveMaxAge = resolve
    })
    const pushService = {
      cleanupStaleSessions: async (maxAgeMs: number) => {
        resolveMaxAge(maxAgeMs)
        return 0
      },
      cleanupExpiredDeliveries: async () => 0,
      cleanupExpiredReceipts: async () => 0,
    } as unknown as PushService
    const cleanup = createPushSessionCleanup(pushService, { intervalMs: 1 })

    cleanup.start()
    const maxAgeMs = await requestedMaxAge
    cleanup.stop()

    expect({ coversExpiryWindow: maxAgeMs >= SESSION_EXPIRY_WINDOW_MS }).toEqual({ coversExpiryWindow: true })
  })
})
