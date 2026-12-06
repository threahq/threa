import { afterEach, describe, expect, it } from "vitest"
import { emojiMark, selectionText } from "./range-text"

describe("selectionText", () => {
  afterEach(() => {
    document.body.replaceChildren()
  })

  it("should keep table cells apart when a selection holding a drawn emoji crosses them", () => {
    const table = document.createElement("table")
    const row = table.insertRow()
    row.insertCell().textContent = "alpha"
    const emoji = document.createElement("span")
    Object.entries(emojiMark("🎉")).forEach(([name, value]) => emoji.setAttribute(name, value))
    row.insertCell().append(emoji, " beta")
    document.body.append(table)
    const range = document.createRange()
    range.selectNodeContents(table)
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.addRange(range)

    expect(selectionText(selection, range).split(/\s+/).filter(Boolean)).toEqual(["alpha", "🎉", "beta"])
  })
})
