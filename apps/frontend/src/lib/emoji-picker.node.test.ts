import { describe, it, expect } from "vitest"
import type { EmojiEntry } from "@threahq/types"
import {
  EMOJI_LIST_MIN_HEIGHT,
  buildQuickEmojis,
  buildShortcodeIndex,
  filterBySearch,
  filterForColonTrigger,
  fitEmojiListHeight,
  recentSectionFits,
  stripShortcodeColons,
  indexToCoord,
  moveSelection,
  pickRecentlyUsed,
  sortByDefaultOrder,
} from "./emoji-picker"

function make(shortcode: string, group: string, order: number, aliases?: string[], keywords?: string[]): EmojiEntry {
  return {
    shortcode,
    emoji: shortcode,
    type: "native",
    group,
    order,
    aliases: aliases ?? [shortcode],
    keywords: keywords ?? [],
  }
}

const smile = make("smile", "smileys", 1)
const grin = make("grin", "smileys", 2)
const dog = make("dog", "animals", 1)
const cat = make("cat", "animals", 2)
const pizza = make("pizza", "food", 1)
const rocket = make("rocket", "travel", 1)
const flag = make("flag_us", "flags", 1)

const all = [rocket, flag, pizza, dog, cat, smile, grin]

function custom(name: string): EmojiEntry {
  return {
    shortcode: name,
    emoji: `:${name}:`,
    type: "custom",
    group: "custom",
    order: 0,
    aliases: [name],
    keywords: [],
    imageUrl: `https://cdn.example/${name}.png`,
  }
}

describe("custom emoji in the picker", () => {
  const parrot = custom("party_parrot")
  const blob = custom("blob_wave")

  it("sorts custom emoji first, alphabetically, whatever order they arrive in", () => {
    expect(sortByDefaultOrder([smile, parrot, dog, blob]).map((e) => e.shortcode)).toEqual([
      "blob_wave",
      "party_parrot",
      "smile",
      "dog",
    ])
  })

  it("finds a custom emoji by name in search and the colon trigger", () => {
    const list = [...all, parrot, blob]
    expect({
      search: filterBySearch(list, "parrot").map((e) => e.shortcode),
      colon: filterForColonTrigger(list, "party").map((e) => e.shortcode),
    }).toEqual({ search: ["party_parrot"], colon: ["party_parrot"] })
  })
})

describe("sortByDefaultOrder", () => {
  it("orders by group first, then in-group order", () => {
    const sorted = sortByDefaultOrder(all)
    expect(sorted.map((e) => e.shortcode)).toEqual(["smile", "grin", "dog", "cat", "pizza", "rocket", "flag_us"])
  })
})

describe("pickRecentlyUsed", () => {
  it("returns only emojis with weight > 0, sorted weight desc", () => {
    const weights = { dog: 5, smile: 10, pizza: 2 }
    const recent = pickRecentlyUsed(all, weights, 10)
    expect(recent.map((e) => e.shortcode)).toEqual(["smile", "dog", "pizza"])
  })
})

describe("filterBySearch", () => {
  it("matches any alias substring, case-insensitive", () => {
    const poop = make("poop", "people", 10, ["poop", "hankey", "shit"])
    const matches = filterBySearch([smile, poop], "HANKEY")
    expect(matches.map((e) => e.shortcode)).toEqual(["poop"])
  })

  it("admits fuzzy subsequence matches after substring matches", () => {
    const thumbsUp = make("thumbs_up", "people", 1, ["thumbs_up", "+1"])
    const tulip = make("tulip", "animals", 1)
    const setup = make("setup", "objects", 1)
    // "setup" contains "tup" raw; thumbs_up (boundary-aligned, quality 1) and
    // tulip (gapped) only match as subsequences, in quality order behind it.
    const matches = filterBySearch([smile, tulip, thumbsUp, setup], "tup")
    expect(matches.map((e) => e.shortcode)).toEqual(["setup", "thumbs_up", "tulip"])
  })

  it("ranks visible shortcode matches above hidden alias matches regardless of input order", () => {
    const happy = make("happy_face", "people", 1, ["happy_face", "smile_alt"])
    const matches = filterBySearch([happy, smile], "smile")
    expect(matches.map((e) => e.shortcode)).toEqual(["smile", "happy_face"])
  })

  it("matches search keywords, which no shortcode spells", () => {
    const cry = make("cry", "smileys", 1, ["cry"], ["sad", "unhappy", "tear"])
    expect(filterBySearch([smile, cry], "unhappy").map((e) => e.shortcode)).toEqual(["cry"])
  })
})

describe("filterForColonTrigger", () => {
  const tongue = { ...make("stuck_out_tongue", "smileys", 1), emoticons: [":p", ":P"] }
  const slight = { ...make("slightly_smiling_face", "smileys", 2), emoticons: [":)"] }
  const pleading = make("pleading_face", "smileys", 3)
  const pensive = make("pensive", "smileys", 4)
  const partying = make("partying_face", "smileys", 5)
  const pray = make("pray", "people", 1)
  // 🅿️ carries the bare letter as a keyword, an exact match for the query "p".
  const parking = make("parking", "symbols", 1, ["parking", "p_button"], ["button", "p"])
  const emojis = [tongue, slight, pleading, pensive, partying, pray, parking]
  const shortcodes = (entries: EmojiEntry[]) => entries.map((entry) => entry.shortcode)

  it.each(["p", "P"])("leads `:%s` with the emoticon's emoji, ahead of an exact keyword match", (query) => {
    expect(shortcodes(filterForColonTrigger(emojis, query))).toEqual([
      "stuck_out_tongue",
      "parking",
      "pleading_face",
      "pensive",
      "partying_face",
      "pray",
    ])
  })

  it.each([
    ["pl", "pleading_face"],
    ["pe", "pensive"],
    ["pr", "pray"],
    ["pa", "partying_face"],
  ])("leaves `:%s` to the search, which is no longer the emoticon", (query, first) => {
    const found = shortcodes(filterForColonTrigger(emojis, query))
    expect({ first: found[0], tongue: found.includes("stuck_out_tongue") }).toEqual({ first, tongue: false })
  })

  it("stays empty for an emoticon no search matches, so `:)` opens no picker", () => {
    expect(filterForColonTrigger(emojis, ")")).toEqual([])
  })
})

describe("buildShortcodeIndex", () => {
  it("resolves aliases as well as primary shortcodes", () => {
    const poop = make("poop", "people", 10, ["poop", "hankey", "shit"])
    const index = buildShortcodeIndex([poop])
    expect(index.get("hankey")).toBe(poop)
    expect(index.get("poop")).toBe(poop)
    expect(index.get("nope")).toBeUndefined()
  })

  it("never lets another emoji's alias shadow a primary shortcode", () => {
    // A stale cached list can carry an alias that has since been reassigned;
    // the primary must still win, whatever the input order.
    const stale = make("old", "objects", 1, ["old", "smile"])
    expect(buildShortcodeIndex([smile, stale]).get("smile")).toBe(smile)
    expect(buildShortcodeIndex([stale, smile]).get("smile")).toBe(smile)
  })
})

describe("stripShortcodeColons", () => {
  it("unwraps :name: and leaves a bare name alone", () => {
    expect(stripShortcodeColons(":smile:")).toBe("smile")
    expect(stripShortcodeColons("smile")).toBe("smile")
  })
})

describe("indexToCoord", () => {
  it("maps indices in the recent section", () => {
    const g = { recentCount: 12, allCount: 100, columns: 8 }
    expect(indexToCoord(0, g)).toEqual({ section: "recent", row: 0, col: 0 })
    expect(indexToCoord(7, g)).toEqual({ section: "recent", row: 0, col: 7 })
    expect(indexToCoord(8, g)).toEqual({ section: "recent", row: 1, col: 0 })
    expect(indexToCoord(11, g)).toEqual({ section: "recent", row: 1, col: 3 })
  })
})

describe("buildQuickEmojis", () => {
  // Extra fixtures for a larger pool so fill-to-count is testable
  const heart = make("heart", "symbols", 1)
  const fire = make("fire", "symbols", 2)
  const joy = make("joy", "smileys", 3)
  const pool = [smile, grin, dog, cat, pizza, rocket, flag, heart, fire, joy]

  it("fills from weighted emojis first, sorted by weight desc", () => {
    const weights = { dog: 5, smile: 10, pizza: 2 }
    const result = buildQuickEmojis(pool, weights, 3)
    expect(result.map((e) => e.shortcode)).toEqual(["smile", "dog", "pizza"])
  })

  it("falls back to defaults when weighted emojis are insufficient", () => {
    // Only 1 weighted emoji; defaults fill the rest
    const weights = { dog: 3 }
    const defaults = ["smile", "grin"]
    const result = buildQuickEmojis(pool, weights, 3, defaults)
    expect(result.map((e) => e.shortcode)).toEqual(["dog", "smile", "grin"])
  })

  it("excludes shortcodes in excludeShortcodes from all passes", () => {
    const weights = { smile: 10, dog: 5 }
    const excluded = new Set(["smile", "dog"])
    const result = buildQuickEmojis(pool, weights, 2, [], excluded)
    expect(result.map((e) => e.shortcode)).not.toContain("smile")
    expect(result.map((e) => e.shortcode)).not.toContain("dog")
    expect(result).toHaveLength(2)
  })
})

describe("moveSelection", () => {
  const g = { recentCount: 12, allCount: 100, columns: 8 }

  it("ArrowRight moves forward across the whole flat space", () => {
    expect(moveSelection(0, "ArrowRight", g)).toBe(1)
    expect(moveSelection(11, "ArrowRight", g)).toBe(12) // recent → all
    expect(moveSelection(111, "ArrowRight", g)).toBe(111) // last item clamps
  })

  describe("ArrowDown", () => {
    it("moves within recent when next row exists and has the col", () => {
      // row 0 col 3 (index 3) → row 1 col 3 (index 11), which exists (recent has 12 items)
      expect(moveSelection(3, "ArrowDown", g)).toBe(11)
    })

    it("from last full recent row jumps to all row 0 same col", () => {
      const full = { recentCount: 8, allCount: 100, columns: 8 }
      // index 3 is row 0 col 3 (last recent row) → all row 0 col 3 = 8 + 3 = 11
      expect(moveSelection(3, "ArrowDown", full)).toBe(11)
    })
  })

  describe("ArrowUp", () => {
    it("from all row 0 jumps back into recent last row same col", () => {
      // all row 0 col 5 (index 17) → recent has 12 items, last row is row 1 (cols 0..3).
      // target col 5 → clamp to last recent index = 11.
      expect(moveSelection(17, "ArrowUp", g)).toBe(11)
    })

    it("within all, moves up by one row", () => {
      expect(moveSelection(20, "ArrowUp", g)).toBe(12)
    })
  })
})

describe("fitEmojiListHeight", () => {
  it("shrinks the list so chrome plus list fit the available space", () => {
    expect(fitEmojiListHeight(300, 120)).toBe(180)
  })

  it("stops shrinking at two rows rather than collapsing the grid", () => {
    expect(fitEmojiListHeight(120, 200)).toBe(EMOJI_LIST_MIN_HEIGHT)
    expect(fitEmojiListHeight(0, 0)).toBe(EMOJI_LIST_MIN_HEIGHT)
  })
})

describe("recentSectionFits", () => {
  it("drops the section rather than let it squeeze the grid below two rows", () => {
    expect(recentSectionFits(195, 98, 30)).toBe(false)
    expect(recentSectionFits(120, 98, 30)).toBe(false)
  })
})
