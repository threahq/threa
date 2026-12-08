import { describe, it, expect } from "bun:test"
import {
  resolveActiveStatus,
  resolveNotificationPause,
  isStatusContentful,
  type UserStatusFields,
  type UserNotificationPauseFields,
} from "./user-status"

describe("isStatusContentful", () => {
  it("requires an emoji or non-empty text", () => {
    expect(isStatusContentful({ emoji: null, text: null })).toBe(false)
    expect(isStatusContentful({ emoji: null, text: "   " })).toBe(false)
    expect(isStatusContentful({ emoji: "dart", text: null })).toBe(true)
    expect(isStatusContentful({ emoji: null, text: "Focusing" })).toBe(true)
    expect(isStatusContentful({ emoji: "dart", text: "Focusing" })).toBe(true)
  })
})

describe("resolveActiveStatus", () => {
  const now = new Date("2026-06-04T12:00:00Z")

  it("masks a status whose expiry has passed", () => {
    const expired = new Date(now.getTime() - 60_000).toISOString()
    expect(resolveActiveStatus({ statusEmoji: "dart", statusText: "Focus", statusExpiresAt: expired }, now)).toBeNull()
  })
})

describe("resolveNotificationPause", () => {
  const now = new Date("2026-06-04T12:00:00Z")
  const future = new Date(now.getTime() + 60 * 60_000).toISOString()
  const past = new Date(now.getTime() - 60_000).toISOString()

  const fields = (
    over: Partial<UserStatusFields & UserNotificationPauseFields> = {}
  ): UserStatusFields & UserNotificationPauseFields => ({
    statusEmoji: null,
    statusText: null,
    statusExpiresAt: null,
    statusPausesNotifications: false,
    notificationsPausedUntil: null,
    notificationsPausedIndefinitely: false,
    ...over,
  })

  it("pauses for the status window when the active status pauses notifications", () => {
    expect(
      resolveNotificationPause(
        fields({
          statusEmoji: "no_bell",
          statusText: "Do not disturb",
          statusExpiresAt: future,
          statusPausesNotifications: true,
        }),
        now
      )
    ).toEqual({ until: future, source: "status" })
  })

  it("ignores the pause flag once the status itself has expired", () => {
    expect(
      resolveNotificationPause(
        fields({
          statusEmoji: "no_bell",
          statusText: "Do not disturb",
          statusExpiresAt: past,
          statusPausesNotifications: true,
        }),
        now
      )
    ).toBeNull()
  })

  it("honors a manual timed pause and masks an elapsed one", () => {
    expect(resolveNotificationPause(fields({ notificationsPausedUntil: future }), now)).toEqual({
      until: future,
      source: "manual",
    })
    expect(resolveNotificationPause(fields({ notificationsPausedUntil: past }), now)).toBeNull()
  })

  it("reports both sources and keeps the later end", () => {
    const later = new Date(now.getTime() + 120 * 60_000).toISOString()
    expect(
      resolveNotificationPause(
        fields({
          statusEmoji: "no_bell",
          statusText: "DND",
          statusExpiresAt: future,
          statusPausesNotifications: true,
          notificationsPausedUntil: later,
        }),
        now
      )
    ).toEqual({ until: later, source: "both" })
  })
})
