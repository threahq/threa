import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import * as deviceModule from "@/lib/device"
import {
  getShortcutAction,
  matchesKeyBinding,
  detectConflicts,
  getEffectiveKeyBinding,
  keyEventToBinding,
  getEffectiveEditorBindings,
  isSafeShortcutBinding,
  resolveShortcutBindingUpdate,
  formatKeyBinding,
  QUICK_JUMP_ACTION_ID,
  captureBindingForAction,
  quickJumpSlotFromEvent,
  defaultKeyOf,
} from "./keyboard-shortcuts"

beforeEach(() => {
  vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("getEffectiveKeyBinding", () => {
  it("returns default key when no custom bindings", () => {
    expect(getEffectiveKeyBinding("formatBold")).toBe("mod+b")
  })

  it("returns custom binding when set", () => {
    expect(getEffectiveKeyBinding("formatBold", { formatBold: "mod+shift+b" })).toBe("mod+shift+b")
  })

  it("returns undefined when set to 'none' (disabled)", () => {
    expect(getEffectiveKeyBinding("formatBold", { formatBold: "none" })).toBeUndefined()
  })
})

describe("detectConflicts", () => {
  it("detects conflict when two actions share the same binding", () => {
    const conflicts = detectConflicts({ toggleSidebar: "mod+b" })
    const conflicting = conflicts.get("mod+b")
    expect(conflicting).toBeDefined()
    expect(conflicting).toContain("toggleSidebar")
    expect(conflicting).toContain("formatBold")
  })

  it("excludes disabled shortcuts from conflict detection", () => {
    const conflicts = detectConflicts({ formatBold: "none", toggleSidebar: "mod+b" })
    expect(conflicts.get("mod+b")).toBeUndefined()
  })
})

describe("keyEventToBinding", () => {
  it("converts Ctrl+B to mod+b", () => {
    const event = new KeyboardEvent("keydown", { key: "b", ctrlKey: true })
    expect(keyEventToBinding(event)).toBe("mod+b")
  })

  it("refuses to capture Escape — it is reserved for close/cancel flows", () => {
    const event = new KeyboardEvent("keydown", { key: "Escape" })
    expect(keyEventToBinding(event)).toBeNull()
  })

  it("rejects unsafe bare printable keys", () => {
    expect(keyEventToBinding(new KeyboardEvent("keydown", { key: "b" }))).toBeNull()
    expect(keyEventToBinding(new KeyboardEvent("keydown", { key: "B", shiftKey: true }))).toBeNull()
  })

  it("captures keys whose names contain + when the shortcut is otherwise safe", () => {
    const event = new KeyboardEvent("keydown", { key: "+", metaKey: true, shiftKey: true })
    expect(keyEventToBinding(event)).toBe("mod+shift++")
  })
})

describe("isSafeShortcutBinding", () => {
  it("allows modified shortcuts and function keys", () => {
    expect(isSafeShortcutBinding("mod+b")).toBe(true)
    expect(isSafeShortcutBinding("alt+k")).toBe(true)
    expect(isSafeShortcutBinding("f6")).toBe(true)
  })

  it("rejects unsafe bare printable bindings", () => {
    expect(isSafeShortcutBinding("b")).toBe(false)
    expect(isSafeShortcutBinding("shift+b")).toBe(false)
    expect(isSafeShortcutBinding("shift++")).toBe(false)
  })

  it("rejects Escape in any form — reserved for close/cancel flows", () => {
    expect(isSafeShortcutBinding("escape")).toBe(false)
    expect(isSafeShortcutBinding("mod+escape")).toBe(false)
    expect(isSafeShortcutBinding("shift+escape")).toBe(false)
  })
})

describe("parse and format bindings", () => {
  it("matches bindings whose key contains +", () => {
    const event = new KeyboardEvent("keydown", { key: "+", metaKey: true, shiftKey: true })
    expect(matchesKeyBinding(event, "mod+shift++")).toBe(true)
  })
})

describe("getEffectiveEditorBindings", () => {
  it("excludes editor bindings that conflict with global app shortcuts", () => {
    const bindings = getEffectiveEditorBindings({ toggleSidebar: "mod+b" })
    expect(bindings.formatBold).toBeUndefined()
    expect(bindings.formatItalic).toBe("mod+i")
  })

  it("should exclude an editor binding when a global shortcut presses the same chord through ctrl", () => {
    const bindings = getEffectiveEditorBindings({ toggleSidebar: "ctrl+b" })
    expect(bindings.formatBold).toBeUndefined()
  })

  it("excludes unsafe editor bindings that would hijack typing", () => {
    const bindings = getEffectiveEditorBindings({ formatBold: "b" })
    expect(bindings.formatBold).toBeUndefined()
  })
})

describe("resolveShortcutBindingUpdate", () => {
  it("builds a single update that clears conflicting bindings", () => {
    expect(resolveShortcutBindingUpdate({}, "toggleSidebar", "mod+b")).toEqual({
      formatBold: "none",
      toggleSidebar: "mod+b",
    })
  })

  it("should store no override when an action is bound back to its default", () => {
    expect(resolveShortcutBindingUpdate({ toggleSidebar: "mod+b", formatBold: "none" }, "formatBold", "mod+b")).toEqual(
      { toggleSidebar: "none" }
    )
  })
})

describe("sidebarQuickJump shortcut", () => {
  it("conflicts on any slot in the range, not just the stored one", () => {
    expect(detectConflicts({ toggleSidebar: "mod+2" })).toEqual(
      new Map([["mod+2", [QUICK_JUMP_ACTION_ID, "toggleSidebar"]]])
    )
    expect(detectConflicts({ [QUICK_JUMP_ACTION_ID]: "alt+1", toggleSidebar: "alt+9" })).toEqual(
      new Map([["alt+9", [QUICK_JUMP_ACTION_ID, "toggleSidebar"]]])
    )
  })

  it("resolves a slot from any digit under the bound modifiers", () => {
    const event = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init)
    expect(quickJumpSlotFromEvent(event({ key: "1", metaKey: true }), "mod+1")).toBe(1)
    expect(quickJumpSlotFromEvent(event({ key: "7", ctrlKey: true }), "mod+1")).toBe(7)
    expect(quickJumpSlotFromEvent(event({ key: "™", code: "Digit2", altKey: true }), "alt+1")).toBe(2)
    expect(quickJumpSlotFromEvent(event({ key: "1" }), "mod+1")).toBeNull()
    expect(quickJumpSlotFromEvent(event({ key: "1", metaKey: true, shiftKey: true }), "mod+1")).toBeNull()
    expect(quickJumpSlotFromEvent(event({ key: "0", metaKey: true }), "mod+1")).toBeNull()
  })

  it("captures any digit as the whole 1-9 range and refuses everything else", () => {
    const capture = (init: KeyboardEventInit) =>
      captureBindingForAction(QUICK_JUMP_ACTION_ID, new KeyboardEvent("keydown", init))
    expect(capture({ key: "4", metaKey: true, altKey: true })).toBe("mod+alt+1")
    expect(capture({ key: "2", altKey: true })).toBe("alt+1")
    expect(capture({ key: "Meta", metaKey: true })).toBeNull()
    expect(capture({ key: "k", metaKey: true })).toBeNull()
    expect(capture({ key: "1" })).toBeNull()
  })
})

describe("pane shortcuts", () => {
  const PANE_ACTIONS = ["closePane", "reopenPane", "nextPaneTab", "previousPaneTab", "nextPane", "previousPane"]
  const realPlatform = navigator.platform

  function installed(value: boolean) {
    vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(value)
  }
  function platform(value: string) {
    Object.defineProperty(navigator, "platform", { configurable: true, get: () => value })
  }
  const key = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init)

  afterEach(() => {
    platform(realPlatform)
  })

  it("should default to keys a browser tab keeps when in a browser, and the app's own once installed", () => {
    installed(false)
    expect(PANE_ACTIONS.map((id) => getEffectiveKeyBinding(id))).toEqual([
      "alt+w",
      "alt+shift+t",
      "alt+]",
      "alt+[",
      "alt+.",
      "alt+,",
    ])
    installed(true)
    expect(PANE_ACTIONS.map((id) => getEffectiveKeyBinding(id))).toEqual([
      "mod+w",
      "mod+shift+t",
      "ctrl+tab",
      "ctrl+shift+tab",
      "alt+.",
      "alt+,",
    ])
  })

  it("should keep every default free of conflicts whether installed or not", () => {
    for (const value of [false, true]) {
      installed(value)
      expect(detectConflicts()).toEqual(new Map())
      for (const id of PANE_ACTIONS) expect(isSafeShortcutBinding(defaultKeyOf(getShortcutAction(id)!)!)).toBe(true)
    }
  })

  it("should match Alt bindings by physical key when Alt rewrites the character", () => {
    platform("MacIntel")
    expect(matchesKeyBinding(key({ key: "∑", code: "KeyW", altKey: true }), "alt+w")).toBe(true)
    expect(matchesKeyBinding(key({ key: "“", code: "BracketLeft", altKey: true }), "alt+[")).toBe(true)
    expect(matchesKeyBinding(key({ key: "ˇ", code: "KeyT", altKey: true, shiftKey: true }), "alt+shift+t")).toBe(true)
    expect(matchesKeyBinding(key({ key: "≥", code: "Period", altKey: true }), "alt+.")).toBe(true)
    expect(matchesKeyBinding(key({ key: "[", code: "Digit8", altKey: true }), "alt+[")).toBe(false)
    expect(matchesKeyBinding(key({ key: "w", code: "Comma", metaKey: true }), "mod+w")).toBe(true)
  })

  it("should not match mod+[ when AltGr types [ on a Nordic layout", () => {
    platform("Win32")
    expect({
      altGr: matchesKeyBinding(key({ key: "[", code: "Digit8", ctrlKey: true, altKey: true }), "mod+["),
      ctrlBracket: matchesKeyBinding(key({ key: "[", code: "BracketLeft", ctrlKey: true }), "mod+["),
    }).toEqual({ altGr: false, ctrlBracket: true })
  })

  it("should leave characters ⌥ types on a Mac to the composer", () => {
    platform("MacIntel")
    expect(matchesKeyBinding(key({ key: "[", code: "BracketLeft", altKey: true }), "alt+[")).toBe(false)
    expect(matchesKeyBinding(key({ key: "]", code: "BracketRight", altKey: true }), "alt+]")).toBe(false)
    expect(keyEventToBinding(key({ key: "[", code: "Digit8", altKey: true }))).toBeNull()
  })

  it("should keep the character under Control, so a rebind sees the chord it takes", () => {
    for (const [name, modifier] of [
      ["Win32", { ctrlKey: true }],
      ["MacIntel", { metaKey: true }],
    ] as const) {
      platform(name)
      expect(keyEventToBinding(key({ key: "§", code: "Backquote", ...modifier }))).toBe("mod+§")
      expect(detectConflicts({ nextPane: "mod+§" }).get("mod+§")).toEqual(["toggleSidebar", "nextPane"])
    }
    platform("Win32")
    const altGrE = key({ key: "€", code: "KeyE", ctrlKey: true, altKey: true })
    expect(keyEventToBinding(altGrE)).toBe("mod+alt+€")
    expect(matchesKeyBinding(altGrE, "mod+alt+€")).toBe(true)
    expect(matchesKeyBinding(altGrE, "mod+alt+e")).toBe(false)
  })

  it("should see ctrl and mod as one chord, since mod answers to Control on a Mac too", () => {
    installed(true)
    for (const name of ["Win32", "MacIntel"]) {
      platform(name)
      expect(detectConflicts({ toggleSidebar: "mod+tab" }).get("mod+tab")).toEqual(["toggleSidebar", "nextPaneTab"])
    }
  })

  it("should clear the binding a Mac's Control chord takes over when one action is rebound onto it", () => {
    installed(true)
    platform("MacIntel")
    expect(resolveShortcutBindingUpdate({}, "toggleSidebar", "ctrl+tab")).toEqual({
      nextPaneTab: "none",
      toggleSidebar: "ctrl+tab",
    })
  })

  it("should capture Control on a Mac as ctrl and as mod elsewhere", () => {
    platform("MacIntel")
    expect(keyEventToBinding(key({ key: "Tab", ctrlKey: true }))).toBe("ctrl+tab")
    expect(keyEventToBinding(key({ key: "w", metaKey: true }))).toBe("mod+w")
    expect(keyEventToBinding(key({ key: "∑", code: "KeyW", altKey: true }))).toBe("alt+w")
    expect(formatKeyBinding("ctrl+shift+tab")).toBe("⌃⇧⇥")
    platform("Win32")
    expect(keyEventToBinding(key({ key: "Tab", ctrlKey: true }))).toBe("mod+tab")
    expect(formatKeyBinding("ctrl+shift+tab")).toBe("Ctrl+Shift+Tab")
  })
})

describe("newMessage shortcut", () => {
  function installed(value: boolean) {
    vi.spyOn(deviceModule, "isStandaloneApp").mockReturnValue(value)
  }

  it("should bind mod+n once installed and stay unbound in a browser tab", () => {
    installed(true)
    const installedKey = getEffectiveKeyBinding("newMessage")
    installed(false)
    expect({ installedKey, browserKey: getEffectiveKeyBinding("newMessage") }).toEqual({
      installedKey: "mod+n",
      browserKey: undefined,
    })
  })

  it("should respect a custom binding in a browser tab", () => {
    installed(false)
    expect(getEffectiveKeyBinding("newMessage", { newMessage: "mod+shift+m" })).toBe("mod+shift+m")
  })

  it("should report a conflict when another action takes its key", () => {
    installed(true)
    expect(detectConflicts({ toggleSidebar: "mod+n" }).get("mod+n")).toEqual(
      expect.arrayContaining(["newMessage", "toggleSidebar"])
    )
  })
})
