import { describe, it, expect } from "vitest"
import { countEmojiOnly, presentedEmoji } from "./jumbo-emoji"

const SHORTCODES: Record<string, string> = { smile: "😄", "+1": "👍", tada: "🎉" }
const toEmoji = (shortcode: string) => SHORTCODES[shortcode] ?? null

describe("countEmojiOnly", () => {
  it("counts a custom emoji, whose lookup yields its :name: token", () => {
    const withCustom = (shortcode: string) => (shortcode === "party_parrot" ? ":party_parrot:" : toEmoji(shortcode))
    expect(countEmojiOnly(":party_parrot: :smile:", withCustom)).toBe(2)
  })

  it("counts emoji-only bodies and rejects everything else", () => {
    const cases = [
      ":smile:",
      ":smile::+1: :tada:",
      "😄",
      "😄 👍🎉",
      ":smile: 😄",
      "👨‍👩‍👧‍👦",
      "👍🏽",
      "🇸🇪",
      "🏴󠁧󠁢󠁥󠁮󠁧󠁿",
      "1️⃣",
      "❤️",
      "©",
      "‼",
      "  😄\n\n👍  ",
      "😄 nice",
      "nice :smile:",
      "@kris 😄",
      "**😄**",
      "`😄`",
      "123",
      "#",
      ":unknown:",
      "😄 :unknown:",
      "",
      "   \n",
    ]
    expect(cases.map((markdown) => [markdown, countEmojiOnly(markdown, toEmoji)])).toEqual([
      [":smile:", 1],
      [":smile::+1: :tada:", 3],
      ["😄", 1],
      ["😄 👍🎉", 3],
      [":smile: 😄", 2],
      ["👨‍👩‍👧‍👦", 1],
      ["👍🏽", 1],
      ["🇸🇪", 1],
      ["🏴󠁧󠁢󠁥󠁮󠁧󠁿", 1],
      ["1️⃣", 1],
      ["❤️", 1],
      ["©", 1],
      ["‼", 1],
      ["  😄\n\n👍  ", 2],
      ["😄 nice", null],
      ["nice :smile:", null],
      ["@kris 😄", null],
      ["**😄**", null],
      ["`😄`", null],
      ["123", null],
      ["#", null],
      [":unknown:", null],
      ["😄 :unknown:", null],
      ["", null],
      ["   \n", null],
    ])
  })
})

describe("presentedEmoji", () => {
  it("presents every emoji, with or without its selector or the engine knowing it, but not one asking for its text form", () => {
    const cases = ["🫫", "🫹", "🫺", "🫌", "🫝", "🛙", "🪋", "🪌", "🪍", "⌚", "⌚\u{FE0E}", "❤", "❤\u{FE0E}", "★", "©", "1"]
    expect(cases.map((text) => [text, presentedEmoji(text).length > 0])).toEqual([
      ["🫫", true],
      ["🫹", true],
      ["🫺", true],
      ["🫌", true],
      ["🫝", true],
      ["🛙", true],
      ["🪋", true],
      ["🪌", true],
      ["🪍", true],
      ["⌚", true],
      ["⌚\u{FE0E}", false],
      ["❤", true],
      ["❤\u{FE0E}", false],
      ["★", false],
      ["©", true],
      ["1", false],
    ])
  })
})
