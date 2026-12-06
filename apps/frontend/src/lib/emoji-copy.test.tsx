import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { render } from "@testing-library/react"
import type { EmojiEntry } from "@threahq/types"
import { EmojiText } from "@/components/workspace-emoji"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { installEmojiCopy } from "./emoji-copy"

const PARTY_PARROT: EmojiEntry = {
  shortcode: "party_parrot",
  emoji: ":party_parrot:",
  type: "custom",
  group: "custom",
  order: 0,
  aliases: ["party_parrot"],
  keywords: [],
  id: "custom_emoji_test1",
  imageUrl: "/api/workspaces/ws_1/emojis/custom/custom_emoji_test1.webp",
}

function renderLine(text: string): HTMLElement {
  return render(
    <EmojiProvider emojis={[PARTY_PARROT]}>
      <p data-testid="line">
        <EmojiText>{text}</EmojiText>
      </p>
    </EmojiProvider>
  ).getByTestId("line")
}

/** Selects from `startOffset` into the line's first text node to `endOffset` into its last. */
function select(line: HTMLElement, startOffset: number, endOffset: number): void {
  const texts = Array.from(line.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE)
  const range = document.createRange()
  range.setStart(texts[0]!, startOffset)
  range.setEnd(texts[texts.length - 1]!, endOffset)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function copy(target: Node, { prevented = false } = {}) {
  const data: Record<string, string> = {}
  const event = new Event("copy", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: { setData: (type: string, value: string) => void (data[type] = value) },
  })
  if (prevented) event.preventDefault()
  target.dispatchEvent(event)
  return { data, defaultPrevented: event.defaultPrevented }
}

describe("installEmojiCopy", () => {
  let uninstall: () => void

  beforeEach(() => {
    uninstall = installEmojiCopy()
  })

  afterEach(() => {
    uninstall()
    window.getSelection()?.removeAllRanges()
  })

  it("copies drawn emoji and custom emoji images as their text, in plain text and HTML", () => {
    const line = renderLine("say 👍🏽 to :party_parrot: now")
    select(line, 1, 3)

    expect(copy(line)).toEqual({
      data: { "text/plain": "ay 👍🏽 to :party_parrot: no", "text/html": "ay 👍🏽 to :party_parrot: no" },
      defaultPrevented: true,
    })
  })

  it("leaves a selection without emoji to the browser", () => {
    const line = renderLine("plain words")
    select(line, 0, 5)

    expect(copy(line)).toEqual({ data: {}, defaultPrevented: false })
  })

  it("leaves a copy another handler already took alone", () => {
    const line = renderLine("say 👍🏽 now")
    select(line, 0, 3)

    expect(copy(line, { prevented: true })).toEqual({ data: {}, defaultPrevented: true })
  })
})
