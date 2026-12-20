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
  it("shows title, live status icon, and claim details; primary jumps to the card's event", async () => {
    const { onJumpToMessage } = renderRow(delegationItem())

    expect(screen.getByText("Add rate limiting")).toBeInTheDocument()
    expect(screen.getByRole("img", { name: "Running" })).toBeInTheDocument()
    expect(screen.getByText("Kris's MacBook")).toBeInTheDocument()
    expect(screen.getByText("Installing dependencies")).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: /go to delegation add rate limiting/i }))
    expect(onJumpToMessage).toHaveBeenCalledWith("event_created_1")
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
    expect(screen.getByText("acme/repo#42")).toBeInTheDocument()
    expect(screen.getByText("3×")).toBeInTheDocument()

    const anchor = screen.getByRole("link", { name: /open fix the thing/i })
    expect(anchor).toHaveAttribute("href", "https://github.com/acme/repo/pull/42")
    expect(anchor).toHaveAttribute("target", "_blank")

    await userEvent.click(screen.getByRole("button", { name: "Go to message" }))
    expect(onJumpToMessage).toHaveBeenCalledWith("msg_1")
  })
})

describe("StreamContextRow gallery open", () => {
  it("opens an uploaded media item in the gallery by attachment id", async () => {
    const { onOpenGallery } = renderRow(mediaItem())
    await userEvent.click(screen.getByRole("button", { name: /open shot\.png/i }))
    expect(onOpenGallery).toHaveBeenCalledWith("att_img")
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
      secondary: [screen.getByText("5 replies").textContent, screen.getByText("Ana: Ship it").textContent],
      unread: screen.getByText("3").textContent,
      agent: screen.queryByRole("img", { name: "Agent working" }) !== null,
    }).toEqual({ name: "Launch plan", secondary: ["5 replies", "Ana: Ship it"], unread: "3", agent: true })
  })
})
