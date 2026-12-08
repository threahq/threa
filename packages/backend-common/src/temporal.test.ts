import { describe, it, expect } from "bun:test"
import { isValidIanaTimezone } from "./timezone"
import {
  getUtcOffset,
  hasSameOffset,
  formatTime,
  formatDate,
  monthRangeInTimezone,
  buildTemporalPromptSection,
  type TemporalContext,
  type ParticipantTemporal,
} from "./temporal"

describe("temporal utilities", () => {
  describe("monthRangeInTimezone", () => {
    const NOW = new Date("2026-07-14T12:00:00.000Z")

    it("computes the [start, end) month window as UTC instants of local midnights", () => {
      expect(monthRangeInTimezone("UTC", NOW)).toEqual({
        start: new Date("2026-07-01T00:00:00.000Z"),
        end: new Date("2026-08-01T00:00:00.000Z"),
      })
      // CEST is UTC+2 in July: local July starts at June 30 22:00 UTC
      expect(monthRangeInTimezone("Europe/Stockholm", NOW)).toEqual({
        start: new Date("2026-06-30T22:00:00.000Z"),
        end: new Date("2026-07-31T22:00:00.000Z"),
      })
      // JST is UTC+9 year-round
      expect(monthRangeInTimezone("Asia/Tokyo", NOW)).toEqual({
        start: new Date("2026-06-30T15:00:00.000Z"),
        end: new Date("2026-07-31T15:00:00.000Z"),
      })
      // PDT is UTC-7 in July
      expect(monthRangeInTimezone("America/Los_Angeles", NOW)).toEqual({
        start: new Date("2026-07-01T07:00:00.000Z"),
        end: new Date("2026-08-01T07:00:00.000Z"),
      })
    })

    it("crosses a year boundary and a DST change inside the month", () => {
      // Dec 14 in Stockholm (CET, UTC+1); local instant near UTC midnight
      // still resolves to the local month
      expect(monthRangeInTimezone("Europe/Stockholm", new Date("2026-12-14T12:00:00.000Z"))).toEqual({
        start: new Date("2026-11-30T23:00:00.000Z"),
        end: new Date("2026-12-31T23:00:00.000Z"),
      })
      // October 2026 in Stockholm spans the CEST→CET fallback: start is +2, end is +1
      expect(monthRangeInTimezone("Europe/Stockholm", new Date("2026-10-10T12:00:00.000Z"))).toEqual({
        start: new Date("2026-09-30T22:00:00.000Z"),
        end: new Date("2026-10-31T23:00:00.000Z"),
      })
    })

    it("resolves 'today' by the zone's wall clock, not UTC", () => {
      // 2026-07-31T23:30Z is already August 1 in Tokyo
      const { start } = monthRangeInTimezone("Asia/Tokyo", new Date("2026-07-31T23:30:00.000Z"))
      expect(start).toEqual(new Date("2026-07-31T15:00:00.000Z"))
    })
  })

  describe("isValidIanaTimezone", () => {
    it("rejects garbage, empty, and oversized input", () => {
      expect(isValidIanaTimezone("Not/AZone")).toBe(false)
      expect(isValidIanaTimezone("")).toBe(false)
      expect(isValidIanaTimezone("<script>")).toBe(false)
      expect(isValidIanaTimezone("x".repeat(65))).toBe(false)
    })
  })

  describe("getUtcOffset", () => {
    it("should handle UTC timezone", () => {
      const date = new Date("2026-01-06T12:00:00Z")
      const offset = getUtcOffset("UTC", date)
      expect(offset).toBe("UTC+0")
    })

    it("should handle positive offsets", () => {
      const date = new Date("2026-01-06T12:00:00Z")
      const offset = getUtcOffset("Europe/Stockholm", date)
      // Stockholm is UTC+1 in winter
      expect(offset).toBe("UTC+1")
    })
  })

  describe("hasSameOffset", () => {
    it("should return true when all offsets are the same", () => {
      expect(hasSameOffset(["UTC+1", "UTC+1", "UTC+1"])).toBe(true)
    })

    it("should return false when offsets differ", () => {
      expect(hasSameOffset(["UTC+1", "UTC+3"])).toBe(false)
    })

    it("should return true for single offset", () => {
      expect(hasSameOffset(["UTC+5"])).toBe(true)
    })
  })

  describe("formatTime", () => {
    it("should respect timezone", () => {
      const date = new Date("2026-01-06T14:30:00Z")
      const time = formatTime(date, "America/New_York", "24h")
      // New York is UTC-5 in winter, so 14:30 UTC = 09:30 EST
      expect(time).toBe("09:30")
    })
  })

  describe("formatDate", () => {
    it("should respect timezone for date boundaries", () => {
      // 2026-01-07T01:00:00Z is still Jan 6 in New York (UTC-5)
      const date = new Date("2026-01-07T01:00:00Z")
      expect(formatDate(date, "America/New_York", "YYYY-MM-DD")).toBe("2026-01-06")
      expect(formatDate(date, "UTC", "YYYY-MM-DD")).toBe("2026-01-07")
    })
  })

  describe("buildTemporalPromptSection", () => {
    const baseContext: TemporalContext = {
      currentTime: "2026-01-06T14:30:00Z",
      timezone: "UTC",
      utcOffset: "UTC+0",
      dateFormat: "YYYY-MM-DD",
      timeFormat: "24h",
    }

    it("should show participant offsets when timezones differ", () => {
      const context: TemporalContext = {
        ...baseContext,
        timezone: "Europe/London",
        utcOffset: "UTC+0",
      }
      const participants: ParticipantTemporal[] = [
        { id: "1", name: "Alice", timezone: "Europe/Stockholm", utcOffset: "UTC+1" },
        { id: "2", name: "Bob", timezone: "America/New_York", utcOffset: "UTC-5" },
      ]
      const section = buildTemporalPromptSection(context, participants)
      expect(section).toContain("canonical")
      expect(section).toContain("Participant timezones")
      expect(section).toContain("Alice: UTC+1")
      expect(section).toContain("Bob: UTC-5")
    })
  })
})
