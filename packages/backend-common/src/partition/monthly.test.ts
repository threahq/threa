import { describe, expect, test } from "bun:test"
import { monthlyPartitionName } from "./monthly"

describe("monthlyPartitionName", () => {
  test("uses UTC, not local time — offset instants straddling the UTC month roll sort by UTC", () => {
    // Explicit offsets (not `Z`) so a local-time implementation fails regardless
    // of the runner's timezone: both instants are the same UTC wall-clock minute
    // on either side of the Aug 1 UTC boundary.
    expect(monthlyPartitionName("access_log", new Date("2026-08-01T00:30:00+02:00"))).toBe("access_log_2026_07")
    expect(monthlyPartitionName("access_log", new Date("2026-08-01T00:30:00-02:00"))).toBe("access_log_2026_08")
  })
})
