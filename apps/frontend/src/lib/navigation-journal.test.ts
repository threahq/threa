import { beforeEach, describe, expect, it } from "vitest"
import {
  EMPTY_JOURNAL,
  journalPath,
  journalTouchesStream,
  journalTarget,
  isJournaledPath,
  readJournal,
  recentStreams,
  recordVisit,
  resetJournalCacheForTests,
  writeJournal,
  type NavigationJournal,
} from "./navigation-journal"

const USER = "usr_1"
const WS = "ws_1"

beforeEach(() => {
  localStorage.clear()
  resetJournalCacheForTests()
})

function journalOf(paths: string[], cursor = paths.length - 1): NavigationJournal {
  return { entries: paths.map((path, i) => ({ path, at: i + 1 })), cursor }
}

describe("journalPath", () => {
  it("keeps the allowlisted params in URL order and strips the rest", () => {
    expect(
      journalPath({
        pathname: `/w/${WS}/s/stream_a`,
        search: "?m=evt_1&panel=stream_b&memo=memo_1&trace=trc_1&media=1",
      })
    ).toBe(`/w/${WS}/s/stream_a?panel=stream_b&trace=trc_1`)
  })
})

describe("isJournaledPath", () => {
  it("journals pages under the workspace but not the index, delegations or memos", () => {
    expect({
      index: isJournaledPath(`/w/${WS}`, WS),
      stream: isJournaledPath(`/w/${WS}/s/stream_a`, WS),
      delegation: isJournaledPath(`/w/${WS}/delegations/dlg_1`, WS),
      memo: isJournaledPath(`/w/${WS}/memos/memo_1`, WS),
      other: isJournaledPath("/settings", WS),
    }).toEqual({ index: false, stream: true, delegation: false, memo: false, other: false })
  })
})

describe("journalTouchesStream", () => {
  it("sees the page stream and every panel tab", () => {
    const path = `/w/${WS}/s/stream_a?panel=stream_b.stream_c`
    expect(journalTouchesStream(path, WS, new Set(["stream_a"]))).toBe(true)
    expect(journalTouchesStream(path, WS, new Set(["stream_c"]))).toBe(true)
    expect(journalTouchesStream(path, WS, new Set(["stream_d"]))).toBe(false)
    expect(journalTouchesStream(`/w/${WS}/board?panel=stream_b`, WS, new Set(["stream_b"]))).toBe(true)
  })
})

describe("recordVisit", () => {
  it("case 1: a matching cursor hint moves the cursor and stamps the entry", () => {
    const journal = journalOf(["/a", "/b", "/c"])
    expect(recordVisit(journal, "/a", 99, { cursorHint: 0, navigationType: "PUSH" })).toEqual({
      entries: [
        { path: "/a", at: 99 },
        { path: "/b", at: 2 },
        { path: "/c", at: 3 },
      ],
      cursor: 0,
    })
  })

  it("case 3: a POP onto the neighbour walks the cursor", () => {
    const journal = journalOf(["/a", "/b", "/c"], 1)
    expect(recordVisit(journal, "/a", 99, { navigationType: "POP" })).toEqual({
      entries: [
        { path: "/a", at: 99 },
        { path: "/b", at: 2 },
        { path: "/c", at: 3 },
      ],
      cursor: 0,
    })
    expect(recordVisit(journal, "/c", 99, { navigationType: "POP" }).cursor).toBe(2)
  })

  it("should rewrite the stop in place when a replace only switches the panel tab on show", () => {
    const journal = journalOf(["/s/x", "/s/x?panel=a.b"])
    expect(recordVisit(journal, "/s/x?panel=a*.b", 99, { navigationType: "REPLACE" })).toEqual({
      entries: [
        { path: "/s/x", at: 1 },
        { path: "/s/x?panel=a*.b", at: 99 },
      ],
      cursor: 1,
    })
  })

  it("case 4: a fresh visit drops everything after the cursor", () => {
    const journal = journalOf(["/a", "/b", "/c"], 0)
    expect(recordVisit(journal, "/d", 99, { navigationType: "PUSH" })).toEqual({
      entries: [
        { path: "/a", at: 1 },
        { path: "/d", at: 99 },
      ],
      cursor: 1,
    })
  })
})

describe("journalTarget", () => {
  it("resolves the neighbouring entries and returns null at the ends", () => {
    const journal = journalOf(["/a", "/b"], 1)
    expect({ back: journalTarget(journal, -1), forward: journalTarget(journal, 1) }).toEqual({
      back: { to: "/a", state: { journalCursor: 0 } },
      forward: null,
    })
    expect(journalTarget(EMPTY_JOURNAL, -1)).toBeNull()
  })
})

describe("recentStreams", () => {
  it("lists distinct stream pages newest first, excluding the one at the cursor", () => {
    const journal = journalOf([
      `/w/${WS}/s/stream_a`,
      `/w/${WS}/board?lens=mine`,
      `/w/${WS}/s/stream_b`,
      `/w/${WS}/s/stream_a?panel=stream_c`,
      `/w/${WS}/s/stream_c`,
    ])
    expect(recentStreams(journal, WS)).toEqual([
      { streamId: "stream_a", href: `/w/${WS}/s/stream_a`, at: 4 },
      { streamId: "stream_b", href: `/w/${WS}/s/stream_b`, at: 3 },
    ])
  })
})

describe("storage", () => {
  it("round-trips a journal and returns a referentially stable snapshot", () => {
    const journal = journalOf([`/w/${WS}/s/stream_a`])
    writeJournal(USER, WS, journal)
    resetJournalCacheForTests()
    const first = readJournal(USER, WS)
    expect(first).toEqual(journal)
    expect(readJournal(USER, WS)).toBe(first)
  })
})
