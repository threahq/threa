import { describe, expect, it } from "bun:test"
import { activityFeedQuerySchema } from "./handlers"

describe("activityFeedQuerySchema", () => {
  it("clamps the limit, keeps a string cursor and reads only the literal 'true' as a flag", () => {
    const feed = (query: Record<string, string | string[]>) => activityFeedQuerySchema.parse(query)

    expect({
      absent: feed({}),
      zero: feed({ limit: "0" }).limit,
      over: feed({ limit: "500" }).limit,
      notANumber: feed({ limit: "abc" }).limit,
      fractional: feed({ limit: "1.5" }).limit,
      empty: feed({ limit: "" }).limit,
      repeated: feed({ limit: ["7"] }).limit,
      repeatedCursor: feed({ cursor: ["a", "b"] }).cursor,
      flags: feed({ cursor: "act_1", unreadOnly: "true", mineOnly: "1", othersOnly: "TRUE" }),
    }).toEqual({
      absent: { limit: 50, cursor: undefined, unreadOnly: false, mineOnly: false, othersOnly: false },
      zero: 1,
      over: 100,
      notANumber: 50,
      fractional: 1.5,
      empty: 50,
      repeated: 7,
      repeatedCursor: undefined,
      flags: { limit: 50, cursor: "act_1", unreadOnly: true, mineOnly: false, othersOnly: false },
    })
  })
})
