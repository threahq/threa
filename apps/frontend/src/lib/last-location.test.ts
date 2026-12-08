import { describe, it, expect, beforeEach } from "vitest"
import {
  sanitizeBoardSearch,
  buildBoardHref,
  freshExactPath,
  getLastLocation,
  setLastLocation,
  EXACT_RESTORE_WINDOW_MS,
  type LastLocation,
} from "./last-location"

const USER = "usr_1"
const WS = "ws_1"

const legacyKey = `threa-last-stream:${USER}:${WS}`

beforeEach(() => localStorage.clear())

describe("sanitizeBoardSearch", () => {
  it("keeps the lens, the board filter axes, and archived", () => {
    // Comma-separated id lists round-trip through URLSearchParams (which
    // percent-encodes the comma, matching savedViewHref's own output), so
    // compare by parsed params rather than raw string.
    const search =
      "?lens=mine&in=stream_a,stream_b&not-in=stream_c&is=dm&not-is=channel&label=lbl_1&not-label=lbl_2&archived=true"
    const out = new URLSearchParams(sanitizeBoardSearch(search))
    expect(Object.fromEntries(out)).toEqual({
      lens: "mine",
      in: "stream_a,stream_b",
      "not-in": "stream_c",
      is: "dm",
      "not-is": "channel",
      label: "lbl_1",
      "not-label": "lbl_2",
      archived: "true",
    })
  })

  it("strips panel, m, and unrelated params", () => {
    expect(sanitizeBoardSearch("?in=stream_a&panel=stream_z&m=evt_1&q=hi")).toBe("?in=stream_a")
  })
})

describe("buildBoardHref", () => {
  it("carries the lens in the query", () => {
    expect(buildBoardHref(WS, { search: "?lens=mine" }, [])).toBe("/w/ws_1/board?lens=mine")
  })

  it("sweeps stale ids out of the in axis against known streams", () => {
    const href = buildBoardHref(WS, { search: "?lens=all&in=stream_a,stream_gone&is=dm" }, ["stream_a", "stream_b"])
    expect(href).toBe("/w/ws_1/board?lens=all&in=stream_a&is=dm")
  })

  it("should keep not-in ids absent from known streams when sweeping the in axis", () => {
    const href = buildBoardHref(WS, { search: "?in=stream_a,stream_gone&not-in=stream_thread_cold" }, ["stream_a"])
    expect(Object.fromEntries(new URLSearchParams(href.split("?")[1]))).toEqual({
      in: "stream_a",
      "not-in": "stream_thread_cold",
    })
  })
})

describe("getLastLocation / setLastLocation round-trip", () => {
  it("round-trips a stream record", () => {
    const record: LastLocation = { surface: "stream", streamId: "stream_a", board: null }
    setLastLocation(USER, WS, record)
    expect(getLastLocation(USER, WS)).toEqual(record)
  })

  it("round-trips a board record and sanitizes its search on write", () => {
    setLastLocation(USER, WS, {
      surface: "board",
      streamId: "stream_a",
      board: { search: "?lens=mine&in=stream_a&panel=stream_z" },
    })
    expect(getLastLocation(USER, WS)).toEqual({
      surface: "board",
      streamId: "stream_a",
      board: { search: "?lens=mine&in=stream_a" },
    })
  })
})

describe("freshExactPath", () => {
  const NOW = 1_700_000_000_000
  const record = (path: string, at: number): LastLocation => ({
    surface: "stream",
    streamId: null,
    board: null,
    exact: { path, at },
  })

  it("returns a fresh in-workspace path verbatim", () => {
    expect(freshExactPath(record("/w/ws_1/board?lens=mine&panel=conv:c_1", NOW - 1000), WS, NOW)).toBe(
      "/w/ws_1/board?lens=mine&panel=conv:c_1"
    )
  })

  it("returns null when stale, missing, cross-workspace, or the bare index", () => {
    expect(freshExactPath(record("/w/ws_1/s/stream_a", NOW - EXACT_RESTORE_WINDOW_MS - 1), WS, NOW)).toBeNull()
    expect(freshExactPath({ surface: "stream", streamId: null, board: null }, WS, NOW)).toBeNull()
    expect(freshExactPath(null, WS, NOW)).toBeNull()
    expect(freshExactPath(record("/w/ws_2/s/stream_a", NOW), WS, NOW)).toBeNull()
    expect(freshExactPath(record("/w/ws_1", NOW), WS, NOW)).toBeNull()
    expect(freshExactPath(record("/w/ws_1/", NOW), WS, NOW)).toBeNull()
    expect(freshExactPath(record("/w/ws_1/?m=evt_1", NOW), WS, NOW)).toBeNull()
  })
})

describe("legacy migration", () => {
  it("falls back to the legacy stream key as a stream surface", () => {
    localStorage.setItem(legacyKey, "stream_legacy")
    expect(getLastLocation(USER, WS)).toEqual({ surface: "stream", streamId: "stream_legacy", board: null })
  })
})
