import { describe, it, expect } from "vitest"
import { deriveMode, getDisplayQuery } from "./quick-switcher"

describe("QuickSwitcher mode detection", () => {
  describe("deriveMode", () => {
    it("should return 'command' for queries starting with >", () => {
      expect(deriveMode(">")).toBe("command")
      expect(deriveMode(">new")).toBe("command")
      expect(deriveMode("> create channel")).toBe("command")
    })

    it("should treat ? as plain stream-search text (message search left the palette)", () => {
      expect(deriveMode("?")).toBe("stream")
      expect(deriveMode("?error")).toBe("stream")
      expect(deriveMode("? find logs")).toBe("stream")
    })
  })

  describe("getDisplayQuery", () => {
    describe("command mode", () => {
      it("should strip leading > and whitespace", () => {
        expect(getDisplayQuery(">new", "command")).toBe("new")
        expect(getDisplayQuery("> new", "command")).toBe("new")
        expect(getDisplayQuery(">  new channel", "command")).toBe("new channel")
      })
    })
  })
})
