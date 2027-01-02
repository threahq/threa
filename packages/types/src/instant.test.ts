import { describe, expect, test } from "bun:test"
import { z } from "zod"
import { instantSchema } from "./instant"

describe("instantSchema", () => {
  test.each(["2026-01-01T10:00Z", "2026-01-01T10:00:00Z", "2026-01-01T10:00:00.123Z"])("accepts %s", (value) => {
    expect(instantSchema().parse(value)).toBe(value)
  })

  test.each(["2026-01-01", "2026-02-30T10:00Z", "2026-01-01T10:00", "2026-01-01T10:00+02:00", "soon", ""])(
    "rejects %p",
    (value) => {
      expect(instantSchema().safeParse(value).error?.issues[0]?.message).toBe("Invalid ISO datetime")
    }
  )

  test("accepts an offset without seconds only when offsets are allowed", () => {
    expect(instantSchema({ offset: true }).safeParse("2026-01-01T10:00+02:00").success).toBe(true)
  })

  test("is published as an ordinary date-time string", () => {
    expect(z.toJSONSchema(instantSchema())).toMatchObject({ type: "string", format: "date-time" })
  })
})
