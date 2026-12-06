import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter, useLocation } from "react-router-dom"
import { StreamContextRow } from "./stream-context-row"
import * as hooks from "@/hooks"
import * as agentActivityStore from "@/stores/agent-activity-store"
import * as workspaceStore from "@/stores/workspace-store"
import type {
  ContextItem,
  DelegationContextItem,
  DocContextItem,
  FileContextItem,
  LinkContextItem,
  MediaContextItem,
  PullRequestContextItem,
  ThreadContextItem,
} from "@/lib/stream-context/types"

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(hooks, "useFormattedDate").mockReturnValue({
    formatRelative: () => "now",
  } as unknown as ReturnType<typeof hooks.useFormattedDate>)
})

function linkItem(url: string, overrides: Partial<LinkContextItem> = {}): LinkContextItem {
  return {
    key: `link:${url}`,
    category: "link",
    createdAt: "2026-06-24T10:00:00.000Z",
    sourceMessageId: "msg_1",
    snippet: "",
    url,
    title: "A link",
    siteName: null,
    faviconUrl: null,
    imageUrl: null,
    previewKind: "generic",
    badge: null,
    refCount: 1,
    ...overrides,
  }
}

function LocationProbe() {
  const loc = useLocation()
  return <div data-testid="location">{`${loc.pathname}${loc.search}`}</div>
}

function renderRow(item: ContextItem) {
  const onOpenGallery = vi.fn()
  const onJumpToMessage = vi.fn()
  render(
    <MemoryRouter initialEntries={["/start"]}>
      <StreamContextRow
        workspaceId="ws_1"
        item={item}
        onJumpToMessage={onJumpToMessage}
        onOpenThread={vi.fn()}
        onOpenMemo={vi.fn()}
        onOpenGallery={onOpenGallery}
      />
      <LocationProbe />
    </MemoryRouter>
  )
  return { onOpenGallery, onJumpToMessage }
}

const itemBase = { createdAt: "2026-06-24T10:00:00.000Z", sourceMessageId: "msg_1", snippet: "" }

function mediaItem(overrides: Partial<MediaContextItem> = {}): MediaContextItem {
  return {
    ...itemBase,
    key: "media:att_img",
    category: "media",
    mediaKind: "image",
    attachmentId: "att_img",
    giphyUrl: null,
    filename: "shot.png",
    ...overrides,
  }
}

function fileItem(overrides: Partial<FileContextItem> = {}): FileContextItem {
  return {
    ...itemBase,
    key: "file:att_pdf",
    category: "file",
    attachmentId: "att_pdf",
    fileCategory: "pdf",
    mimeType: "application/pdf",
    filename: "spec.pdf",
    sizeBytes: 10,
    ...overrides,
  }
}

function delegationItem(overrides: Partial<DelegationContextItem> = {}): DelegationContextItem {
  return {
    ...itemBase,
    key: "delegation:dlg_1",
    category: "delegation",
    sourceMessageId: "event_created_1",
    delegationId: "dlg_1",
    title: "Add rate limiting",
    status: "running",
    claimedByLabel: "Kris's MacBook",
    statusNote: "Installing dependencies",
    resultMessageId: null,
    ...overrides,
  }
}

describe("StreamContextRow delegation", () => {
  it("shows title, live status pill, and claim details; primary jumps to the card's event", async () => {
    const { onJumpToMessage } = renderRow(delegationItem())

    expect(screen.getByText("Add rate limiting")).toBeInTheDocument()
    expect(screen.getByText("Running")).toBeInTheDocument()
    expect(screen.getByText("Kris's MacBook · Installing dependencies")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: /go to delegation add rate limiting/i }))
    expect(onJumpToMessage).toHaveBeenCalledWith("event_created_1")
  })

  it("falls back to a generic secondary line when nothing has claimed it", () => {
    renderRow(delegationItem({ status: "open", claimedByLabel: null, statusNote: null }))
    expect(screen.getByText("Open")).toBeInTheDocument()
    expect(screen.getByText("Delegated task")).toBeInTheDocument()
  })

  it("styles expired work as active", () => {
    renderRow(delegationItem({ status: "expired", claimedByLabel: null, statusNote: null }))
    const expired = screen.getByText("Claim expired")
    expect(expired).toHaveClass("bg-primary/15", "text-primary")
    expect(screen.getByText("Add rate limiting")).not.toHaveClass("line-through")
  })

  it("labels an authoritative reopened delegation Open with active styling", () => {
    renderRow(delegationItem({ status: "open", claimedByLabel: null, statusNote: null }))
    expect(screen.getByText("Open")).toHaveClass("bg-sky-500/15")
    expect(screen.getByText("Add rate limiting")).not.toHaveClass("line-through")
  })

  it("renders inert (no dead-click button) when the created event id is missing", () => {
    renderRow(delegationItem({ sourceMessageId: null }))
    expect(screen.getByText("Add rate limiting")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /go to delegation/i })).not.toBeInTheDocument()
  })
})

describe("StreamContextRow link", () => {
  const origin = window.location.origin

  it("routes a same-origin link in-app (no new tab) and navigates on click", async () => {
    renderRow(linkItem(`${origin}/w/ws_1/s/stream_2?m=msg_3`))

    const anchor = screen.getByRole("link", { name: /open a link/i })
    expect(anchor).toHaveAttribute("href", "/w/ws_1/s/stream_2?m=msg_3")
    expect(anchor).not.toHaveAttribute("target")

    await userEvent.click(anchor)
    expect(screen.getByTestId("location")).toHaveTextContent("/w/ws_1/s/stream_2?m=msg_3")
  })

  it("opens an external link in a new tab and does not navigate in-app", async () => {
    renderRow(linkItem("https://github.com/acme/repo/pull/42"))

    const anchor = screen.getByRole("link", { name: /open a link/i })
    expect(anchor).toHaveAttribute("href", "https://github.com/acme/repo/pull/42")
    expect(anchor).toHaveAttribute("target", "_blank")
    expect(anchor).toHaveAttribute("rel", expect.stringContaining("noopener"))
    expect(screen.getByTestId("location")).toHaveTextContent("/start")
  })
})

function pullRequestItem(overrides: Partial<PullRequestContextItem> = {}): PullRequestContextItem {
  return {
    ...itemBase,
    key: "pull_request:https://github.com/acme/repo/pull/42",
    category: "pull_request",
    url: "https://github.com/acme/repo/pull/42",
    owner: "acme",
    repo: "repo",
    number: 42,
    title: "Fix the thing",
    state: "merged",
    refCount: 1,
    ...overrides,
  }
}

describe("StreamContextRow pull request", () => {
  it("shows the title, state, and reference; opens GitHub in a new tab and jumps to the message", async () => {
    const { onJumpToMessage } = renderRow(pullRequestItem({ refCount: 3 }))

    expect(screen.getByText("Fix the thing")).toBeInTheDocument()
    expect(screen.getByText("Merged")).toBeInTheDocument()
    expect(screen.getByText("acme/repo#42 · 3×")).toBeInTheDocument()

    const anchor = screen.getByRole("link", { name: /open fix the thing/i })
    expect(anchor).toHaveAttribute("href", "https://github.com/acme/repo/pull/42")
    expect(anchor).toHaveAttribute("target", "_blank")

    await userEvent.click(screen.getByRole("button", { name: "Go to message" }))
    expect(onJumpToMessage).toHaveBeenCalledWith("msg_1")
  })

  it.each([
    ["open", "Open"],
    ["closed", "Closed"],
  ] as const)("labels a %s PR %s", (state, label) => {
    renderRow(pullRequestItem({ state }))
    expect(screen.getByText(label)).toBeInTheDocument()
  })

  it("falls back to the owner/repo#number reference with no state before the preview lands", () => {
    renderRow(pullRequestItem({ title: null, state: null }))

    expect(screen.getByRole("link", { name: "Open acme/repo#42" })).toBeInTheDocument()
    for (const label of ["Open", "Merged", "Closed"]) expect(screen.queryByText(label)).toBeNull()
  })
})

describe("StreamContextRow gallery open", () => {
  it("opens an uploaded media item in the gallery by attachment id", async () => {
    const { onOpenGallery } = renderRow(mediaItem())
    await userEvent.click(screen.getByRole("button", { name: /open shot\.png/i }))
    expect(onOpenGallery).toHaveBeenCalledWith("att_img")
  })

  it.each([
    ["a picture that opens the gallery", 1024 * 1024, true],
    ["a file row that jumps to its message", 150 * 1024 * 1024, false],
  ] as const)("should render an uploaded image as %s when it is %i bytes", async (_case, sizeBytes, renderable) => {
    const { onOpenGallery, onJumpToMessage } = renderRow(mediaItem({ sizeBytes }))
    const thumbnail = document.querySelector("img")
    await userEvent.click(screen.getByRole("button", { name: renderable ? /open shot\.png/i : /go to message/i }))
    expect({
      thumbnail: thumbnail?.getAttribute("src")?.includes("variant=thumbnail") ?? false,
      gallery: onOpenGallery.mock.calls,
      jumped: onJumpToMessage.mock.calls,
    }).toEqual({
      thumbnail: renderable,
      gallery: renderable ? [["att_img"]] : [],
      jumped: renderable ? [] : [["msg_1"]],
    })
  })

  it("opens an inline Giphy item in the gallery by its sentinel key", async () => {
    const { onOpenGallery } = renderRow(
      mediaItem({
        key: "media:giphy",
        mediaKind: "gif",
        attachmentId: null,
        giphyUrl: "https://media.giphy.com/media/abc/giphy.gif",
        filename: "party",
      })
    )
    await userEvent.click(screen.getByRole("button", { name: /open party/i }))
    expect(onOpenGallery).toHaveBeenCalledWith("giphy:https://media.giphy.com/media/abc/giphy.gif")
  })

  it("opens a previewable file (pdf) in the gallery", async () => {
    const { onOpenGallery, onJumpToMessage } = renderRow(fileItem())
    await userEvent.click(screen.getByRole("button", { name: /open spec\.pdf/i }))
    expect(onOpenGallery).toHaveBeenCalledWith("att_pdf")
    expect(onJumpToMessage).not.toHaveBeenCalled()
  })

  it("jumps to the message for a non-previewable file instead of opening the gallery", async () => {
    const { onOpenGallery, onJumpToMessage } = renderRow(
      fileItem({ fileCategory: "archive", mimeType: "application/zip", filename: "bundle.zip" })
    )
    await userEvent.click(screen.getByRole("button", { name: /go to message with bundle\.zip/i }))
    expect(onJumpToMessage).toHaveBeenCalledWith("msg_1")
    expect(onOpenGallery).not.toHaveBeenCalled()
  })
})

describe("StreamContextRow thread", () => {
  const thread: ThreadContextItem = {
    ...itemBase,
    key: "thread:stream_t1",
    category: "thread",
    snippet: "Anchor text",
    threadId: "stream_t1",
    replyCount: 2,
    lastReplyPreview: null,
  }

  function spyStore(streams: unknown[], unreadCounts: Record<string, number>, agentActive: boolean) {
    vi.spyOn(workspaceStore, "useWorkspaceStreams").mockReturnValue(
      streams as ReturnType<typeof workspaceStore.useWorkspaceStreams>
    )
    vi.spyOn(workspaceStore, "useWorkspaceUnreadState").mockReturnValue({
      unreadCounts,
    } as unknown as ReturnType<typeof workspaceStore.useWorkspaceUnreadState>)
    vi.spyOn(agentActivityStore, "useAgentActivityForStream").mockReturnValue(
      (agentActive ? [{ sessionId: "session_1" }] : []) as unknown as ReturnType<
        typeof agentActivityStore.useAgentActivityForStream
      >
    )
    vi.spyOn(hooks, "useActors").mockReturnValue({
      getActorName: () => "Ana",
    } as unknown as ReturnType<typeof hooks.useActors>)
  }

  it("should show the live name, reply count, latest reply, unread count and agent dot when the thread is in the store", () => {
    spyStore(
      [
        {
          id: "stream_t1",
          type: "thread",
          displayName: "Launch plan",
          replyCount: 5,
          lastMessagePreview: {
            authorId: "usr_ana",
            authorType: "user",
            content: "**Ship** it",
            createdAt: "2026-06-24T11:00:00.000Z",
          },
        },
      ],
      { stream_t1: 3 },
      true
    )
    renderRow(thread)

    expect({
      name: screen.getByText("Launch plan").textContent,
      secondary: screen.getByText(/5 replies/).textContent,
      unread: screen.getByText("3").textContent,
      agent: screen.queryByRole("img", { name: "Agent working" }) !== null,
    }).toEqual({ name: "Launch plan", secondary: "5 replies · Ana: Ship it", unread: "3", agent: true })
  })

  it("should fall back to the feed snapshot when the thread is not in the store", () => {
    spyStore([], {}, false)
    renderRow(thread)

    expect({
      name: screen.getByText("Anchor text").textContent,
      secondary: screen.getByText(/2 replies/).textContent,
      agent: screen.queryByRole("img", { name: "Agent working" }) !== null,
    }).toEqual({ name: "Anchor text", secondary: "2 replies", agent: false })
  })
})

describe("StreamContextRow doc", () => {
  const doc: DocContextItem = {
    ...itemBase,
    key: "doc:stream_doc1:",
    category: "doc",
    sourceMessageId: "event_doc1",
    docId: "stream_doc1",
    title: "Plan",
    refCount: 1,
  }

  function spyDocInStore(displayName: string | null | undefined) {
    vi.spyOn(workspaceStore, "useWorkspaceStream").mockReturnValue(
      (displayName === undefined ? undefined : { id: "stream_doc1", type: "doc", displayName }) as ReturnType<
        typeof workspaceStore.useWorkspaceStream
      >
    )
  }

  it("should show the store's live title, link to the doc and jump to where it came from", async () => {
    spyDocInStore("Launch plan")
    const { onJumpToMessage } = renderRow(doc)

    const anchor = screen.getByRole("link", { name: "Open doc Launch plan" })
    await userEvent.click(screen.getByRole("button", { name: "Go to message" }))

    expect({
      href: anchor.getAttribute("href"),
      secondary: screen.getByText("Doc").textContent,
      jumpedTo: onJumpToMessage.mock.calls[0]?.[0],
    }).toEqual({ href: "/w/ws_1/s/stream_doc1", secondary: "Doc", jumpedTo: "event_doc1" })
  })

  it("should fall back to the feed's title when the doc is not in the store", () => {
    spyDocInStore(undefined)
    renderRow({ ...doc, refCount: 2, snippet: "see the plan" })

    expect({
      link: screen.getByRole("link").textContent,
      secondary: screen.getByText(/see the plan/).textContent,
    }).toEqual({ link: "Open doc Plan", secondary: "see the plan · 2×" })
  })

  it("should label an untitled doc Untitled", () => {
    spyDocInStore(null)
    renderRow({ ...doc, title: null })

    expect(screen.getByRole("link").textContent).toBe("Open doc Untitled")
  })
})
