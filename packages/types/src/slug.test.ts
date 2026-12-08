import { describe, test, expect } from "bun:test"
import { isValidSlug, SLUG_MAX_LENGTH, MENTION_PATTERN, CHANNEL_PATTERN } from "./slug"

describe("slug validation", () => {
  describe("isValidSlug", () => {
    test("accepts valid slugs", () => {
      const validSlugs = [
        "ariadne",
        "alice",
        "user-1",
        "customer-support",
        "a",
        "a1",
        "team-42",
        "q1-2025-planning",
        "tech_lead",
        "hello_world",
        "team_alpha-1",
        "teamx__alerts-info", // consecutive separators allowed
        "foo--bar",
        "a__b",
      ]

      for (const slug of validSlugs) {
        expect(isValidSlug(slug)).toBe(true)
      }
    })

    test("rejects invalid slugs", () => {
      const invalidSlugs = [
        "", // empty
        "123", // starts with number
        "1abc", // starts with number
        "-abc", // starts with hyphen
        "_abc", // starts with underscore
        "abc-", // ends with hyphen
        "abc_", // ends with underscore
        "ABC", // uppercase
        "aBc", // mixed case
        "hello.world", // dot
        "hello world", // space
        "café", // unicode
        "a".repeat(SLUG_MAX_LENGTH + 1), // too long
      ]

      for (const slug of invalidSlugs) {
        expect(isValidSlug(slug)).toBe(false)
      }
    })
  })
})

describe("trigger token patterns", () => {
  const matches = (pattern: RegExp, text: string) =>
    [...text.matchAll(new RegExp(pattern.source, pattern.flags))].map((m) => m[1])

  test("an @slug matches only as a whole token", () => {
    const cases: Array<[string, string[]]> = [
      ["@kris", ["kris"]],
      ["hi @kris and @pierre-boberg", ["kris", "pierre-boberg"]],
      ["thanks @kris.", ["kris"]],
      ["@kris, @pierre: look!", ["kris", "pierre"]],
      ["(cc @kris)", ["kris"]],
      ["@threahq/bots", []],
      ["`@kris`", []],
      ["mail kris@threa.io", []],
      ["@kris.foo", []],
      ["@kris's", []],
      ["@kris-", []],
      ["x@kris", []],
      ["@Kris", []],
    ]
    expect(cases.map(([text]) => [text, matches(MENTION_PATTERN, text)])).toEqual(cases)
  })

  test("a #slug matches only as a whole token", () => {
    const cases: Array<[string, string[]]> = [
      ["see #general", ["general"]],
      ["see #general.", ["general"]],
      ["#general/sub", []],
      ["notes#general", []],
      ["`#general`", []],
      ["#readme.md", []],
    ]
    expect(cases.map(([text]) => [text, matches(CHANNEL_PATTERN, text)])).toEqual(cases)
  })
})
