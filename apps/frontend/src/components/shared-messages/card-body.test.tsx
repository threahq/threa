import { describe, expect, it } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import type { ReactNode } from "react"
import { MediaGalleryProvider } from "@/contexts"
import { SharedMessageCardBody } from "./card-body"
import type { AttachmentSummary } from "@threahq/types"
import type { SharedMessageSource } from "@/hooks/use-shared-message-source"
import { seedStream } from "@/test/workspace-rows"

function renderUnderRoute(node: ReactNode, initialPath = "/w/ws_1/s/current") {
  return render(
    <MemoryRouter initialEntries={[initialPath]}>
      <Routes>
        <Route path="/w/:workspaceId/s/:streamId" element={<MediaGalleryProvider>{node}</MediaGalleryProvider>} />
      </Routes>
    </MemoryRouter>
  )
}

describe("SharedMessageCardBody — Slice 2 placeholders", () => {
  it("renders the privacy stub for the private state, leaking only kind + visibility", () => {
    const source: SharedMessageSource = {
      status: "private",
      sourceStreamKind: "channel",
      sourceVisibility: "private",
    }
    renderUnderRoute(<SharedMessageCardBody source={source} fallbackAuthor="Should not appear" />)

    expect(screen.queryByText("Should not appear")).not.toBeInTheDocument()
    expect(screen.getByText("Private message")).toBeInTheDocument()
    expect(screen.getByText(/references content you don't have access to in a private channel/i)).toBeInTheDocument()
  })

  it("renders a navigable link for the truncated state when the viewer has the source stream", async () => {
    await seedStream("ws_1", "stream_deep")
    const source: SharedMessageSource = {
      status: "truncated",
      streamId: "stream_deep",
      messageId: "msg_deep",
    }
    renderUnderRoute(<SharedMessageCardBody source={source} fallbackAuthor="" />)

    const link = await screen.findByRole("link", { name: /open in source stream/i })
    expect(link.getAttribute("href")).toBe("/w/ws_1/s/stream_deep?m=msg_deep")
  })

  it("keeps a grant-only viewer out of a truncated share's source stream", () => {
    const source: SharedMessageSource = { status: "truncated", streamId: "stream_hidden", messageId: "msg_deep" }
    renderUnderRoute(<SharedMessageCardBody source={source} fallbackAuthor="" />)

    expect(screen.getByText(/references a deeper share/)).toBeInTheDocument()
    expect(screen.queryByRole("link")).not.toBeInTheDocument()
  })
})

const RESOLVED: SharedMessageSource = {
  status: "resolved",
  contentMarkdown: "the pinned body",
  authorId: "usr_1",
  actorType: "user",
  authorName: "Ada",
  editedAt: null,
  attachments: [],
  version: 2,
  currentRevision: 2,
  range: null,
  sourceReadable: true,
}

describe("SharedMessageCardBody — pinned references", () => {
  it("links to the source when it was edited after the share was pinned", () => {
    renderUnderRoute(
      <SharedMessageCardBody
        source={{ ...RESOLVED, currentRevision: 3 }}
        fallbackAuthor=""
        sourceHref="/w/ws_1/s/stream_src?m=msg_1"
      />
    )

    const link = screen.getByRole("link", { name: /edited since/i })
    expect(link.getAttribute("href")).toBe("/w/ws_1/s/stream_src?m=msg_1")
    expect(screen.getByText("the pinned body")).toBeInTheDocument()
  })

  it("says nothing when the source still reads as it was pinned", () => {
    renderUnderRoute(<SharedMessageCardBody source={RESOLVED} fallbackAuthor="" sourceHref="/w/ws_1/s/s?m=m" />)
    expect(screen.queryByText(/edited since/i)).not.toBeInTheDocument()
  })
})

describe("SharedMessageCardBody — source link", () => {
  const href = "/w/ws_1/s/stream_src?m=msg_1"

  it("offers the head's jump as the only link to the source when the viewer can open it", () => {
    renderUnderRoute(<SharedMessageCardBody source={RESOLVED} fallbackAuthor="" sourceHref={href} linkHead />)

    const links = screen.getAllByRole("link")
    expect(links).toHaveLength(1)
    expect(links[0]).toHaveAccessibleName("Open shared message")
    expect(links[0].getAttribute("href")).toBe(href)
  })

  it("renders no source links when the viewer only holds a share grant", () => {
    renderUnderRoute(
      <SharedMessageCardBody
        source={{ ...RESOLVED, currentRevision: 3, sourceReadable: false }}
        fallbackAuthor=""
        sourceHref={href}
        linkHead
      />
    )

    expect(screen.queryByRole("link")).not.toBeInTheDocument()
    expect(screen.getByText("Ada")).toBeInTheDocument()
    expect(screen.getByText("Edited since")).toBeInTheDocument()
  })
})

describe("SharedMessageCardBody — inline images", () => {
  const strip: AttachmentSummary = { id: "att_strip", filename: "strip.png", mimeType: "image/png", sizeBytes: 10 }
  const inline: AttachmentSummary = { id: "att_inline", filename: "inline.png", mimeType: "image/png", sizeBytes: 10 }
  const inlineLink = (a: AttachmentSummary) =>
    `[${a.filename}](attachment:${a.id} "threa-attachment:filename=${a.filename}&mimeType=image%2Fpng&sizeBytes=10&display=inline")`

  it("renders the image in the body paragraph instead of the strip, and opens the gallery at it", async () => {
    const { container } = renderUnderRoute(
      <SharedMessageCardBody
        source={{ ...RESOLVED, contentMarkdown: `look ${inlineLink(inline)} here`, attachments: [strip, inline] }}
        fallbackAuthor=""
      />
    )

    const paragraph = container.querySelector("p")
    expect({
      bodyImages: Array.from(paragraph?.querySelectorAll("img") ?? []).map((img) => img.getAttribute("alt")),
      tiles: screen.getAllByRole("button", { name: /\.png$/ }).map((b) => ({
        name: b.getAttribute("aria-label"),
        inBody: paragraph?.contains(b) ?? false,
      })),
    }).toEqual({
      bodyImages: ["inline.png"],
      tiles: [
        { name: "inline.png", inBody: true },
        { name: "strip.png", inBody: false },
      ],
    })

    fireEvent.click(screen.getByRole("button", { name: "inline.png" }))
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument())
    expect(screen.getByText("2 / 2")).toBeInTheDocument()
  })
})
