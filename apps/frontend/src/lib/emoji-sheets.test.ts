import { beforeEach, describe, expect, it, vi } from "vitest"
import { emojiSheets } from "virtual:emoji-sheets"
import { emojiTile, getEmojiSheetStatus, loadEmojiSheets, setEmojiSheetStatusForTests } from "./emoji-sheets"

function tileOf(sheet: number, stem: string) {
  const { stems, columns } = emojiSheets[sheet]!
  const index = stems.split(",").indexOf(stem)
  return { sheet, column: index % columns, row: Math.floor(index / columns) }
}

describe("emojiTile", () => {
  it("finds base and skin-toned emoji in their sheets, reads U+FE0F as absent, and has none for other text", () => {
    expect({
      base: emojiTile("😄"),
      toned: emojiTile("👍🏽"),
      variation: emojiTile("❤️"),
      unknown: emojiTile("a"),
    }).toEqual({
      base: tileOf(0, "1f604"),
      toned: tileOf(1, "1f44d_1f3fd"),
      variation: tileOf(0, "2764"),
      unknown: null,
    })
  })
})

describe("loadEmojiSheets", () => {
  beforeEach(() => {
    setEmojiSheetStatusForTests("loading")
  })

  function stubImages(decode: (src: string) => Promise<void>) {
    vi.stubGlobal(
      "Image",
      class {
        src = ""
        decode() {
          return decode(this.src)
        }
      }
    )
  }

  it("is ready once every sheet has decoded, with an element in the page drawing from each", async () => {
    const decoded: string[] = []
    stubImages(async (src) => void decoded.push(src))

    await loadEmojiSheets()

    expect({
      status: getEmojiSheetStatus(),
      decoded,
      drawn: emojiSheets.map(
        (_, sheet) => getComputedStyle(document.querySelector(`.emoji-sheet-${sheet}`)!).backgroundImage
      ),
    }).toEqual({
      status: "ready",
      decoded: emojiSheets.map((sheet) => sheet.url),
      drawn: emojiSheets.map((sheet) => `url("${sheet.url}")`),
    })
  })

  it("fails for the session, naming the sheet, when one sheet cannot decode", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    const failing = emojiSheets[1]!.url
    stubImages(async (src) => {
      if (src === failing) throw new Error("decode failed")
    })

    await loadEmojiSheets()

    expect({ status: getEmojiSheetStatus(), logged: error.mock.calls.map(([message]) => message) }).toEqual({
      status: "failed",
      logged: [expect.stringContaining(failing)],
    })
  })

  it("fails for the session after 30 s without the sheets, and stays failed when they arrive late", async () => {
    vi.useFakeTimers()
    try {
      vi.spyOn(console, "error").mockImplementation(() => {})
      const arrive: (() => void)[] = []
      stubImages(() => new Promise((resolve) => arrive.push(resolve)))

      const loaded = loadEmojiSheets()
      await vi.advanceTimersByTimeAsync(29_999)
      const before = getEmojiSheetStatus()
      await vi.advanceTimersByTimeAsync(1)
      await loaded
      arrive.forEach((resolve) => resolve())
      await vi.advanceTimersByTimeAsync(0)

      expect({ before, after: getEmojiSheetStatus() }).toEqual({ before: "loading", after: "failed" })
    } finally {
      vi.useRealTimers()
    }
  })

  it("keeps waiting while the tab is in the background, and counts the 30 s from when it is shown", async () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
    try {
      vi.spyOn(console, "error").mockImplementation(() => {})
      stubImages(() => new Promise(() => {}))

      const loaded = loadEmojiSheets()
      await vi.advanceTimersByTimeAsync(120_000)
      const hidden = getEmojiSheetStatus()
      visibility.mockReturnValue("visible")
      document.dispatchEvent(new Event("visibilitychange"))
      await vi.advanceTimersByTimeAsync(29_999)
      const shown = getEmojiSheetStatus()
      await vi.advanceTimersByTimeAsync(1)
      await loaded

      expect({ hidden, shown, after: getEmojiSheetStatus() }).toEqual({
        hidden: "loading",
        shown: "loading",
        after: "failed",
      })
    } finally {
      visibility.mockRestore()
      vi.useRealTimers()
    }
  })
})
