import { describe, test, expect } from "bun:test"
import { toShortcode, toEmoji, normalizeMessage } from "./emoji"
import emojiData from "./emoji-data.json"

describe("Emoji Library", () => {
  describe("toShortcode", () => {
    test("should convert raw emoji to shortcode", () => {
      expect(toShortcode("👍")).toBe(":+1:")
      expect(toShortcode("👎")).toBe(":-1:")
      expect(toShortcode("❤️")).toBe(":heart:")
      expect(toShortcode("🎉")).toBe(":tada:")
      expect(toShortcode("🔥")).toBe(":fire:")
      expect(toShortcode("🚀")).toBe(":rocket:")
    })

    test("should return null for invalid emoji", () => {
      expect(toShortcode("not-an-emoji")).toBeNull()
      expect(toShortcode("123")).toBeNull()
      expect(toShortcode("abc")).toBeNull()
    })
  })

  describe("toEmoji", () => {
    test("should convert shortcode to emoji", () => {
      expect(toEmoji(":+1:")).toBe("👍")
      expect(toEmoji(":-1:")).toBe("👎")
      expect(toEmoji(":heart:")).toBe("❤️")
      expect(toEmoji(":tada:")).toBe("🎉")
      expect(toEmoji(":fire:")).toBe("🔥")
    })
  })

  describe("dataset integrity", () => {
    // The shortcode regex used everywhere a shortcode crosses the wire
    // (composer input rule, toShortcode/toEmoji APIs). If a shortcode in
    // the JSON doesn't satisfy this, it cannot round-trip through the
    // system — catch it here rather than at runtime.
    const SHORTCODE_BODY = /^[a-z0-9_+-]+$/

    test("no shortcode collisions across emojis", () => {
      // Every shortcode (primary or alias) must map to exactly one emoji.
      // Without this, toEmoji() becomes ambiguous and which mapping wins
      // depends on JSON insertion order — a silent footgun when expanding
      // aliases. If this fails, the failure message lists every offending
      // shortcode and the emojis fighting over it.
      const owners = new Map<string, string[]>()
      for (const { emoji, shortcodes } of emojiData.emojis) {
        for (const shortcode of shortcodes) {
          const list = owners.get(shortcode) ?? []
          if (!list.includes(emoji)) list.push(emoji)
          owners.set(shortcode, list)
        }
      }
      const collisions = Array.from(owners.entries())
        .filter(([, emojis]) => emojis.length > 1)
        .map(([shortcode, emojis]) => `${shortcode} -> ${emojis.join(", ")}`)
      expect(collisions).toEqual([])
    })

    test("every shortcode satisfies the wire-format regex", () => {
      const invalid: string[] = []
      for (const { emoji, shortcodes } of emojiData.emojis) {
        for (const shortcode of shortcodes) {
          if (!SHORTCODE_BODY.test(shortcode)) invalid.push(`${emoji} -> "${shortcode}"`)
        }
      }
      expect(invalid).toEqual([])
    })

    test("should list no ordinary-text emoticon when reading the dataset", () => {
      const ordinaryText = new Set(["8)", "D:", "xp", "XD", "(:"])
      const listed = emojiData.emojis.flatMap(({ emoji, emoticons }) =>
        (emoticons ?? []).filter((emoticon) => ordinaryText.has(emoticon)).map((emoticon) => `${emoji} ${emoticon}`)
      )
      expect(listed).toEqual([])
    })

    test("primary shortcode is canonical for toShortcode()", () => {
      // shortcodes[0] is the wire-format primary that toShortcode() returns
      // and is what gets persisted, displayed in tooltips, and rendered into
      // markdown. Reordering aliases (e.g. swapping a synonym to first) would
      // silently rewrite normalized output and break message-history parity.
      const mismatches = emojiData.emojis
        .map(({ emoji, shortcodes }) => ({
          emoji,
          expected: `:${shortcodes[0]}:`,
          actual: toShortcode(emoji),
        }))
        .filter(({ expected, actual }) => actual !== expected)
        .map(({ emoji, expected, actual }) => `${emoji}: expected ${expected}, got ${actual}`)
      expect(mismatches).toEqual([])
    })
  })

  describe("plain-language search coverage", () => {
    // The dataset used to carry 1.13 shortcodes per emoji and nothing else, so
    // searching the word a person actually thinks of ("sad", "cheers") returned
    // nothing at all. These are the words, not the shortcode spellings — each
    // must be an exact match on some emoji's shortcode or keyword, and the
    // obvious emoji must be among the matches.
    const expectations: Array<{ query: string; expected: string[] }> = [
      { query: "sad", expected: ["😢", "😭", "😔", "☹️"] },
      { query: "cheers", expected: ["🍻"] },
      { query: "celebrate", expected: ["🎉", "🥳"] },
      { query: "thanks", expected: ["🙏"] },
      { query: "angry", expected: ["😠", "😡"] },
      { query: "confused", expected: ["😕", "🫤"] },
      { query: "tired", expected: ["😴", "🥱"] },
      { query: "hug", expected: ["🤗", "🫂"] },
      { query: "oops", expected: ["🤭"] },
      { query: "excited", expected: ["🤩", "🥳"] },
      { query: "disappointed", expected: ["😔", "😞"] },
      { query: "money", expected: ["💰", "🤑"] },
      { query: "idea", expected: ["💡"] },
      { query: "bug", expected: ["🐛"] },
    ]

    for (const { query, expected } of expectations) {
      test(`"${query}" matches ${expected.join("")}`, () => {
        const matched = new Set(
          emojiData.emojis
            .filter((entry) => entry.shortcodes.includes(query) || entry.keywords.includes(query))
            .map((entry) => entry.emoji)
        )
        expect(expected.filter((emoji) => !matched.has(emoji))).toEqual([])
      })
    }
  })

  describe("normalizeMessage", () => {
    test("should convert emoji in text to shortcodes", () => {
      expect(normalizeMessage("Hi there 👋")).toBe("Hi there :wave:")
      expect(normalizeMessage("Great job! 👍")).toBe("Great job! :+1:")
      expect(normalizeMessage("I ❤️ this")).toBe("I :heart: this")
    })

    test("should keep a subdivision flag's tag sequence with its black flag", () => {
      const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"
      const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"
      const wales = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}"

      expect(normalizeMessage(`${england} ${scotland} ${wales} \u{1F3F4}`)).toBe(
        ":england: :scotland: :wales: :black_flag:"
      )
    })

    test("should leave an emoji as its character when U+FE0E asks for its text form", () => {
      expect(normalizeMessage("at ⌚\u{FE0E} and ❤\u{FE0E} ok")).toBe("at ⌚\u{FE0E} and ❤\u{FE0E} ok")
    })
  })
})
