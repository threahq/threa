import { createElement } from "react"
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import type { EmojiEntry } from "@threahq/types"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
import { useMessageMarkdownCopy } from "./use-message-markdown-copy"
import { renderHook, act } from "@testing-library/react"

function dispatchCopy(target: HTMLElement): {
  data: Map<string, string>
  preventedDefault: boolean
} {
  const data = new Map<string, string>()
  let preventedDefault = false
  const event = new Event("copy", { bubbles: true, cancelable: true })
  Object.defineProperty(event, "clipboardData", {
    value: {
      setData: (mime: string, value: string) => {
        data.set(mime, value)
      },
      getData: (mime: string) => data.get(mime) ?? "",
    },
  })
  const originalPreventDefault = event.preventDefault.bind(event)
  event.preventDefault = () => {
    preventedDefault = true
    originalPreventDefault()
  }
  target.dispatchEvent(event)
  return { data, preventedDefault }
}

function selectAll(node: Node): void {
  const selection = window.getSelection()
  if (!selection) throw new Error("no selection")
  selection.removeAllRanges()
  const range = document.createRange()
  range.selectNodeContents(node)
  selection.addRange(range)
}

describe("useMessageMarkdownCopy", () => {
  let body: HTMLDivElement

  beforeEach(() => {
    body = document.createElement("div")
    body.textContent = "Hello world"
    document.body.appendChild(body)
  })

  afterEach(() => {
    body.remove()
    window.getSelection()?.removeAllRanges()
  })

  it("writes contentMarkdown when the entire message body is selected", () => {
    const markdown = "Hello [world](quote:str_1/msg_1/usr_1/user)"
    const { result } = renderHook(() => useMessageMarkdownCopy(markdown))
    act(() => {
      result.current(body)
    })

    selectAll(body)
    const { data, preventedDefault } = dispatchCopy(body)

    expect(preventedDefault).toBe(true)
    expect(data.get("text/plain")).toBe(markdown)
  })

  it("should write each built-in shortcode as its emoji, leaving custom emoji, code and link targets as they are", () => {
    const emojis = [
      { shortcode: "heart", emoji: "❤️", type: "native", group: "symbols", order: 1, aliases: ["heart"], keywords: [] },
      { shortcode: "100", emoji: "💯", type: "native", group: "symbols", order: 2, aliases: ["100"], keywords: [] },
      {
        shortcode: "blob",
        emoji: ":blob:",
        type: "custom",
        group: "custom",
        order: 3,
        aliases: ["blob"],
        keywords: [],
      },
    ] satisfies EmojiEntry[]
    const kept = [
      "`:heart:`",
      "[docs](https://example.com/a:100:b)",
      "[docs](/wiki/a_(b):100:)",
      "https://example.com/c:100:d",
      '```\nconst fence = "```"\nconst value = ":heart:"\n```',
      "~~~text\n:heart:\n~~~",
    ]
    const markdown = `Love :heart: and :blob: and :nope:, \`\`\`inline\`\`\` :100:\n\n${kept.join("\n\n")}\n\n:heart:`
    const { result } = renderHook(() => useMessageMarkdownCopy(markdown), {
      wrapper: ({ children }) => createElement(EmojiProvider, { emojis, children }),
    })
    act(() => {
      result.current(body)
    })

    selectAll(body)

    expect(dispatchCopy(body).data.get("text/plain")).toBe(
      `Love ❤️ and :blob: and :nope:, \`\`\`inline\`\`\` 💯\n\n${kept.join("\n\n")}\n\n❤️`
    )
  })

  it("falls through to default behavior when only a partial selection is made", () => {
    const markdown = "Hello [world](quote:str_1/msg_1/usr_1/user)"
    const { result } = renderHook(() => useMessageMarkdownCopy(markdown))
    act(() => {
      result.current(body)
    })

    const selection = window.getSelection()!
    selection.removeAllRanges()
    const range = document.createRange()
    const textNode = body.firstChild!
    range.setStart(textNode, 0)
    range.setEnd(textNode, 3)
    selection.addRange(range)

    const { data, preventedDefault } = dispatchCopy(body)

    expect(preventedDefault).toBe(false)
    expect(data.get("text/plain")).toBeUndefined()
  })

  it("ignores selections outside the message body", () => {
    const outside = document.createElement("p")
    outside.textContent = "elsewhere"
    document.body.appendChild(outside)

    const markdown = "Hello world"
    const { result } = renderHook(() => useMessageMarkdownCopy(markdown))
    act(() => {
      result.current(body)
    })

    selectAll(outside)
    const { data, preventedDefault } = dispatchCopy(body)

    expect(preventedDefault).toBe(false)
    expect(data.get("text/plain")).toBeUndefined()

    outside.remove()
  })
})
