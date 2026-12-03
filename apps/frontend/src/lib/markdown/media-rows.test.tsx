import { describe, expect, it } from "vitest"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { AttachmentSummary } from "@threahq/types"
import { MediaGalleryProvider } from "@/contexts"
import { MarkdownContent } from "@/components/ui/markdown-content"
import { AttachmentProvider } from "./attachment-context"

const image = (name: string, width = 800, height = 600): AttachmentSummary => ({
  id: `attach_${name}`,
  filename: `${name}.png`,
  mimeType: "image/png",
  sizeBytes: 10,
  width,
  height,
})
const inline = (a: AttachmentSummary) =>
  `[${a.filename}](attachment:${a.id} "threa-attachment:filename=${a.filename}&mimeType=image%2Fpng&sizeBytes=10&display=inline")`

function renderBody(contentMarkdown: string, attachments: AttachmentSummary[]) {
  return render(
    <MemoryRouter>
      <MediaGalleryProvider>
        <AttachmentProvider workspaceId="ws_1" attachments={attachments} contentMarkdown={contentMarkdown}>
          <MarkdownContent content={contentMarkdown} />
        </AttachmentProvider>
      </MediaGalleryProvider>
    </MemoryRouter>
  )
}

/** Each paragraph as the lines a reader sees: text runs, and rows of images by name. */
function bodyLines(container: HTMLElement) {
  return Array.from(container.querySelectorAll(".markdown-content > p")).map((p) =>
    Array.from(p.childNodes).flatMap((node): Array<string | { row: Array<string | null> }> => {
      const row = node instanceof HTMLElement ? node.querySelector("[data-media-row]") : null
      if (row) return [{ row: Array.from(row.querySelectorAll("button")).map((b) => b.getAttribute("aria-label")) }]
      const text = node.textContent?.trim()
      return text ? [text] : []
    })
  )
}

describe("inline images in a message body", () => {
  const a = image("a")
  const b = image("b")
  const c = image("c")

  it("should break text around an image onto lines of its own", () => {
    const { container } = renderBody(`before ${inline(a)} after`, [a])
    expect(bodyLines(container)).toEqual([["before", { row: ["a.png"] }, "after"]])
  })

  it("should keep adjacent images side by side in one row, and start a new row after text", () => {
    const { container } = renderBody(`${inline(a)} ${inline(b)}\nnote\n${inline(c)}`, [a, b, c])
    expect(bodyLines(container)).toEqual([[{ row: ["a.png", "b.png"] }, "note", { row: ["c.png"] }]])
  })

  it("should end a row at a hard break", () => {
    const { container } = renderBody(`${inline(a)}\\\n${inline(b)}`, [a, b])
    expect(bodyLines(container)).toEqual([[{ row: ["a.png"] }, { row: ["b.png"] }]])
  })

  it("should show a lone image whole and images sharing a row as strip tiles", () => {
    renderBody(`${inline(a)}\n\n${inline(b)} ${inline(c)}`, [a, b, c])
    const fit = (name: string) =>
      screen.getByRole("button", { name }).querySelector("img")?.classList.contains("object-scale-down")
    expect({ a: fit("a.png"), b: fit("b.png"), c: fit("c.png") }).toEqual({ a: true, b: false, c: false })
  })

  it("should leave an image inline with text inside a table cell", () => {
    const { container } = renderBody(`| shot |\n| --- |\n| see ${inline(a)} here |`, [a])
    const cell = container.querySelector("td")
    expect({
      text: cell?.textContent?.replace(/\s+/g, " ").trim(),
      rows: cell?.querySelectorAll("[data-media-row]").length,
      image: cell?.querySelector("button")?.getAttribute("aria-label"),
    }).toEqual({ text: "see here", rows: 0, image: "a.png" })
  })
})
