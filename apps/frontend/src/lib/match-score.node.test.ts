import { describe, it, expect } from "vitest"
import { scoreMatch, rankMatches } from "./match-score"

/** Labels that match `query`, best first. */
const ranked = (query: string, labels: string[]) => rankMatches(labels, query, (label) => ({ labels: [label] }))

describe("scoreMatch", () => {
  it("orders the ladder: exact, whole-word prefix, whole word, mid-word prefix, anywhere", () => {
    const labels = ["no", "no_entry", "see_no_evil", "notebook", "piano"]
    expect(ranked("no", labels)).toEqual(labels)
  })

  it("treats whitespace, underscore, and dash as interchangeable separators", () => {
    for (const query of ["thumbs up", "thumbsup", "thumbs-up"]) {
      expect(scoreMatch(query, ["thumbs_up"]), query).toBeLessThan(scoreMatch("thumbs", ["thumbs_up"]))
    }
  })

  it("ranks a keyword hit below the same kind of hit on a label", () => {
    expect(scoreMatch("saved", ["Saved"])).toBeLessThan(scoreMatch("saved", ["Add To-do"], ["saved"]))
    expect(scoreMatch("sav", ["Saved"])).toBeLessThan(scoreMatch("sav", ["Add To-do"], ["saved"]))
  })

  it("ranks every whole-word hit above every partial one, in either field", () => {
    // `sad` must reach 😞 sad_face before 😢 cry, which merely carries "sad"
    // as a keyword — and both before 🎨 palette, which only contains it.
    const labelWholeWord = scoreMatch("sad", ["sad_face"], [])
    const keywordWholeWord = scoreMatch("sad", ["cry"], ["sad"])
    const labelPartial = scoreMatch("sad", ["saddle_up"], [])
    expect(labelWholeWord).toBeLessThan(keywordWholeWord)
    expect(keywordWholeWord).toBeLessThan(labelPartial)
  })

  it("admits fuzzy subsequence matches below every substring match", () => {
    const fuzzy = scoreMatch("thup", ["thumbs_up"])
    expect(fuzzy).not.toBe(Infinity)
    expect(fuzzy).toBeGreaterThan(scoreMatch("ave", ["Add To-do"], ["saved"]))
  })

  it("ranks label fuzzy above keyword fuzzy, and compact fuzzy above scattered", () => {
    const labelFuzzy = scoreMatch("thup", ["thumbs_up"])
    const keywordFuzzy = scoreMatch("thup", ["Something Else"], ["thumbs_up"])
    // Both sides must be admitted matches — an Infinity on the right would
    // let a broken fuzzy band pass a bare lessThan comparison.
    expect(keywordFuzzy).not.toBe(Infinity)
    expect(labelFuzzy).toBeLessThan(keywordFuzzy)

    const compact = scoreMatch("cat", ["cat_face"])
    const scattered = scoreMatch("cat", ["congratulations"])
    expect(scattered).not.toBe(Infinity)
    expect(compact).toBeLessThan(scattered)
  })

  it("returns Infinity when nothing matches", () => {
    expect(scoreMatch("zzz", ["View Saved"], ["bookmark"])).toBe(Infinity)
    expect(scoreMatch("vwxq", ["View Saved"])).toBe(Infinity)
  })

  describe("typo tolerance", () => {
    it("admits the edit classes a subsequence cannot represent", () => {
      // Transposition and substitution each break subsequence matching
      // outright; every one of these used to return Infinity.
      for (const [query, label] of [
        ["thubms", "thumbs_up"],
        ["desing", "design-review"],
        ["recieve", "receive"],
        ["engenering", "engineering"],
        ["smiel", "smile"],
      ] as const) {
        expect(scoreMatch(query, [label]), `${query} → ${label}`).not.toBe(Infinity)
      }
    })

    it("ranks every typo match below every fuzzy and substring match", () => {
      const typo = scoreMatch("thubms", ["thumbs_up"])
      const fuzzy = scoreMatch("thup", ["thumbs_up"])
      const contains = scoreMatch("umb", ["thumbs_up"])
      expect(fuzzy).toBeLessThan(typo)
      expect(contains).toBeLessThan(fuzzy)
    })
  })

  describe("quoted queries", () => {
    it("matches literally, refusing both tolerance bands", () => {
      expect(scoreMatch('"thumbs_up"', ["thumbs_up"])).toBe(0)
      expect(scoreMatch('"thup"', ["thumbs_up"])).toBe(Infinity)
      expect(scoreMatch('"thubms"', ["thumbs_up"])).toBe(Infinity)
    })
  })
})

describe("rankMatches", () => {
  interface Item {
    label: string
    keywords?: string[]
  }
  const text = (item: Item) => ({ labels: [item.label], keywords: item.keywords })

  it("drops non-matches", () => {
    const items: Item[] = [{ label: "View Saved" }, { label: "Open Memory" }]
    expect(rankMatches(items, "saved", text)).toEqual([{ label: "View Saved" }])
  })

  it("preserves input order within a tier (stable)", () => {
    const items: Item[] = [{ label: "saver" }, { label: "saved" }]
    // Both are mid-word label-prefix matches for "save"; definition order decides.
    expect(rankMatches(items, "save", text)).toEqual(items)
  })

  it("appends fuzzy matches after substring matches", () => {
    const items: Item[] = [{ label: "thumbs_up" }, { label: "setup" }, { label: "sun_with_face" }]
    // "setup" contains "tup" raw; "thumbs_up" only matches as a subsequence.
    expect(rankMatches(items, "tup", text)).toEqual([{ label: "setup" }, { label: "thumbs_up" }])
  })
})
