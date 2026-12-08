import { describe, expect, it } from "vitest"
import {
  USAGE_ZONE_PARAM,
  parseUsageTimezoneMode,
  writeUsageTimezoneMode,
  type UsageTimezoneMode,
} from "./usage-timezone-params"

describe("writeUsageTimezoneMode", () => {
  it("round-trips every mode through the URL", () => {
    const modes: UsageTimezoneMode[] = ["device", "workspace"]
    for (const mode of modes) {
      expect(parseUsageTimezoneMode(writeUsageTimezoneMode(new URLSearchParams(), mode).get(USAGE_ZONE_PARAM))).toBe(
        mode
      )
    }
  })
})
