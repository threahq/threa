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
  buildGridLayout,
  buildPickerSections,
  moveSelection,
  sectionAtOffset,
  pickRecentlyUsed,
  searchRecentFirst,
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

describe("searchRecentFirst", () => {
  it("lists the viewer's recent matches first, each emoji once", () => {
    const ship = make("ship", "travel", 1)
    const shipIt = make("ship_it", "objects", 1)
    const results = searchRecentFirst([shipIt], [ship, shipIt], "ship")
    expect(results.map((e) => e.shortcode)).toEqual(["ship_it", "ship"])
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

describe("buildQuickEmojis", () => {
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
  const layout = buildGridLayout([12, 3, 20], 8)
  const move = (index: number, key: Parameters<typeof moveSelection>[1]) => moveSelection(index, key, layout, 3)

  it("moves left and right across the whole flat space, stopping at the ends", () => {
    expect([move(0, "ArrowLeft"), move(11, "ArrowRight"), move(34, "ArrowRight")]).toEqual([0, 12, 34])
  })

  it("keeps the column across section boundaries, clamped to shorter rows", () => {
    expect({
      downIntoShortRecentRow: move(6, "ArrowDown"),
      downIntoShorterSection: move(11, "ArrowDown"),
      downOutOfShortSection: move(14, "ArrowDown"),
      upIntoShortSection: move(22, "ArrowUp"),
      upIntoPreviousSection: move(14, "ArrowUp"),
    }).toEqual({
      downIntoShortRecentRow: 11,
      downIntoShorterSection: 14,
      downOutOfShortSection: 17,
      upIntoShortSection: 14,
      upIntoPreviousSection: 10,
    })
  })

  it("stays put at the first and last rows", () => {
    expect([move(3, "ArrowUp"), move(33, "ArrowDown")]).toEqual([3, 33])
  })

  it("pages by whole rows across sections and jumps to the ends", () => {
    expect({
      pageDown: move(6, "PageDown"),
      pageUp: move(21, "PageUp"),
      pageDownPastEnd: move(21, "PageDown"),
      home: move(21, "Home"),
      end: move(3, "End"),
    }).toEqual({ pageDown: 21, pageUp: 6, pageDownPastEnd: 34, home: 0, end: 34 })
  })
})

describe("buildPickerSections", () => {
  it("leads with recent, keeps category order, puts custom last and omits empty sections", () => {
    const parrot = custom("parrot")
    const sections = buildPickerSections([parrot, ...all], [dog])
    expect(sections.map((s) => [s.key, s.entries.map((e) => e.shortcode)])).toEqual([
      ["recent", ["dog"]],
      ["smileys", ["smile", "grin"]],
      ["animals", ["dog", "cat"]],
      ["food", ["pizza"]],
      ["travel", ["rocket"]],
      ["flags", ["flag_us"]],
      ["custom", ["parrot"]],
    ])
  })
})

describe("sectionAtOffset", () => {
  it("names the section whose header has reached the top of the list", () => {
    const at = (offset: number) => sectionAtOffset(offset, [2, 3, 1], 34, 24)
    expect([at(0), at(91), at(92), at(217), at(218), at(5000)]).toEqual([0, 0, 1, 1, 2, 2])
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
