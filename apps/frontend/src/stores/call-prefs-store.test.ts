import { describe, it, expect, beforeEach } from "vitest"
import { getCallPrefs, resolveSelfMirror, resolveDesktopSurface, __resetCallPrefsForTests } from "./call-prefs-store"

const STORAGE_KEY = "threa:callPrefs:v1"
const DEFAULTS = {
  layout: "speaker",
  filmstripSide: "bottom",
  selfMirror: "auto",
  sideDockWidth: null,
  desktopCallSurface: "keep_last",
  lastDesktopSurface: "floating",
}

beforeEach(() => {
  localStorage.clear()
  __resetCallPrefsForTests()
})

describe("call-prefs-store", () => {
  it("falls back to defaults on malformed JSON", () => {
    localStorage.setItem(STORAGE_KEY, "{not json")
    __resetCallPrefsForTests()
    expect(getCallPrefs()).toEqual(DEFAULTS)
  })

  it("falls back per-field on an out-of-range persisted value", () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        layout: "diagonal",
        filmstripSide: "side",
        desktopCallSurface: "corner",
        lastDesktopSurface: "x",
      })
    )
    __resetCallPrefsForTests()
    expect(getCallPrefs()).toEqual({ ...DEFAULTS, filmstripSide: "side" })
  })
})

describe("resolveDesktopSurface", () => {
  it("keep_last follows the last-used surface when there is no override", () => {
    expect(resolveDesktopSurface("keep_last", "floating", null)).toBe("floating")
    expect(resolveDesktopSurface("keep_last", "sidebar", null)).toBe("sidebar")
  })
})

describe("resolveSelfMirror", () => {
  it("auto mirrors desktop (any camera) and mobile front, not mobile back", () => {
    expect(resolveSelfMirror("auto", { isMobile: false, facingMode: null })).toBe(true)
    expect(resolveSelfMirror("auto", { isMobile: false, facingMode: "environment" })).toBe(true)
    expect(resolveSelfMirror("auto", { isMobile: true, facingMode: "user" })).toBe(true)
    expect(resolveSelfMirror("auto", { isMobile: true, facingMode: null })).toBe(true)
    expect(resolveSelfMirror("auto", { isMobile: true, facingMode: "environment" })).toBe(false)
  })
})
