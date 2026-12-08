import { describe, expect, it } from "bun:test"
import { recentUsageQuerySchema } from "./handlers"

describe("recentUsageQuerySchema", () => {
  it("reads the limit with parseInt, falls back to 50 and clamps to 1..100", () => {
    const limit = (query: Record<string, string | string[]>) => recentUsageQuerySchema.parse(query).limit

    expect({
      absent: limit({}),
      zero: limit({ limit: "0" }),
      negative: limit({ limit: "-5" }),
      over: limit({ limit: "500" }),
      notANumber: limit({ limit: "abc" }),
      trailingText: limit({ limit: "12px" }),
      repeated: limit({ limit: ["7", "9"] }),
    }).toEqual({
      absent: 50,
      zero: 50,
      negative: 1,
      over: 100,
      notANumber: 50,
      trailingText: 12,
      repeated: 7,
    })
  })
})
