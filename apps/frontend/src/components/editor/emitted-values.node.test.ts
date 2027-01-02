import { expect, it } from "vitest"
import { createEmittedValues } from "./emitted-values"

it("recognises its own values in order, including a repeated one, and nothing older or foreign", () => {
  const emitted = createEmittedValues("")
  for (const value of ["a", "ab", "a", "ac"]) emitted.record(value)

  expect(["a", "ab", "a", "ac", "ac", "ab", "other"].map((value) => emitted.consumeEcho(value))).toEqual([
    true,
    true,
    true,
    true,
    true,
    false,
    false,
  ])
})
