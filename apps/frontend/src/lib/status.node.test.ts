import { describe, it, expect } from "vitest"
import { DEFAULT_WORK_SCHEDULE, SYSTEM_DEFAULT_STATUSES, type WorkSchedule } from "@threahq/types"
import { mergeStatusPresets, statusDurationToExpiry } from "./status"

describe("statusDurationToExpiry", () => {
  const now = new Date("2026-06-04T12:00:00Z")

  it("resolves a calendar preset to the next working day's start", () => {
    const expiry = statusDurationToExpiry(
      { kind: "calendar", calendar: "tomorrow-start" },
      "UTC",
      DEFAULT_WORK_SCHEDULE,
      now
    )
    expect(expiry).toBe(new Date("2026-06-05T09:00:00Z").toISOString())
  })

  const sunThuElevenToSeven: WorkSchedule = {
    days: {
      0: [{ start: "11:00", end: "19:00" }],
      1: [{ start: "11:00", end: "19:00" }],
      2: [{ start: "11:00", end: "19:00" }],
      3: [{ start: "11:00", end: "19:00" }],
      4: [{ start: "11:00", end: "19:00" }],
      5: [],
      6: [],
    },
  }

  it("next-working-day-start follows the viewer's own working days, not Mon–Fri", () => {
    const expiry = statusDurationToExpiry(
      { kind: "calendar", calendar: "next-working-day-start" },
      "UTC",
      sunThuElevenToSeven,
      now
    )
    expect(expiry).toBe(new Date("2026-06-07T11:00:00Z").toISOString())
  })
})

describe("mergeStatusPresets", () => {
  it("falls back to system presets when the workspace has none", () => {
    expect(mergeStatusPresets(undefined, [])).toEqual(SYSTEM_DEFAULT_STATUSES)
    expect(mergeStatusPresets([], [])).toEqual(SYSTEM_DEFAULT_STATUSES)
  })
})
