import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { render } from "@testing-library/react"
import { EmojiText } from "@/components/workspace-emoji"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { installEmojiCopy } from "./emoji-copy"

function renderLine(text: string): HTMLElement {
  return render(
    <EmojiProvider emojis={[]}>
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

/** What a browser would put on the clipboard: it reads the selection once the `copy` event has returned. */
function copy(target: Node, { prevented = false } = {}): string {
  const event = new Event("copy", { bubbles: true, cancelable: true })
  if (prevented) event.preventDefault()
  target.dispatchEvent(event)
  return window.getSelection()!.toString()
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))

describe("installEmojiCopy", () => {
  let uninstall: () => void

  beforeEach(() => {
    uninstall = installEmojiCopy()
  })

  afterEach(() => {
    uninstall()
    window.getSelection()?.removeAllRanges()
  })

  it("should hold each selected emoji's character while the browser reads the selection, and none afterwards", async () => {
    const line = renderLine("say 👍🏽 to 🎉 now, not 🚀")
    select(line, 1, 4)

    const drawn = () => Array.from(line.children, (sprite) => [sprite.className, sprite.textContent])
    const before = drawn()

    const copied = copy(line)
    await nextFrame()

    expect({ copied, afterwards: drawn() }).toEqual({ copied: "ay 👍🏽 to 🎉 now", afterwards: before })
  })

  it("should draw the emoji again when a second copy lands before the next frame", async () => {
    const line = renderLine("say 👍🏽 now")
    const sprite = line.querySelector("span")!
    const drawn = sprite.className
    select(line, 0, 3)

    copy(line)
    const copied = copy(line)
    await nextFrame()

    expect({ copied, className: sprite.className, text: sprite.textContent }).toEqual({
      copied: "say 👍🏽 no",
      className: drawn,
      text: "",
    })
  })

  it("should leave a copy another handler already took alone", () => {
    const line = renderLine("say 👍🏽 now")
    select(line, 0, 3)

    expect(copy(line, { prevented: true })).toBe("say  no")
  })
})
