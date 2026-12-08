import { describe, expect, test } from "bun:test"
import { storyboardLayout } from "./layout"

describe("storyboardLayout", () => {
  test("should cap a long video at 100 tiles in a 10x10 grid", () => {
    expect(storyboardLayout(3_600_000)).toEqual({ tileCount: 100, intervalMs: 36_000, columns: 10, rows: 10 })
  })
})
