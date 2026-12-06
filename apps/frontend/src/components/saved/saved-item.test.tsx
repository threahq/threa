import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { render } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { E2E_PLACEHOLDER_CONTENT_MARKDOWN, type SavedMessageView } from "@threahq/types"
import { textWithEmoji } from "@/test"
import { SavedItem } from "./saved-item"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as inputModeModule from "@/hooks/use-input-mode"
import * as contextsModule from "@/contexts"

const WORKSPACE_ID = "ws_1"

function makeView(overrides: Partial<SavedMessageView> = {}): SavedMessageView {
  const now = "2026-01-01T00:00:00.000Z"
  return {
    id: "saved_1",
    workspaceId: WORKSPACE_ID,
    userId: "usr_me",
    messageId: "msg_1",
    streamId: "stream_dm",
    conversationId: null,
    status: "saved",
    title: null,
    note: null,
    remindAt: null,
    reminderSentAt: null,
    savedAt: now,
    statusChangedAt: now,
    unavailableReason: null,
    message: {
      authorId: "usr_peer",
      authorType: "user",
      contentJson: { type: "doc", content: [] },
      contentMarkdown: "hello there",
      createdAt: now,
      editedAt: null,
      // Backend snapshot stores the raw stream.displayName, which is null for DMs.
      streamName: null,
    },
    ...overrides,
  }
}

function mockStore({
  streams = [],
  users = [],
  dmPeers = [],
}: {
  streams?: unknown[]
  users?: unknown[]
  dmPeers?: unknown[]
} = {}) {
  vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue(
    streams as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue(
    users as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>
  )
  vi.spyOn(workspaceStoreModule, "useWorkspaceDmPeers").mockReturnValue(
    dmPeers as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceDmPeers>
  )
}

function mount(saved: SavedMessageView) {
  return render(
    <MemoryRouter>
      <SavedItem saved={saved} workspaceId={WORKSPACE_ID} />
    </MemoryRouter>
  )
}

beforeEach(() => {
  vi.spyOn(inputModeModule, "useInputMode").mockReturnValue("mouse")
  // RelativeTime (rendered in the row footer) reads the timezone/locale from
  // the preferences context.
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { timezone: "UTC", locale: "en-US" },
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("SavedItem stream label", () => {
  it("resolves a DM peer name even when the DM stream is absent from the streams cache", () => {
    // The regression: the streams cache has no entry for this DM, but dmPeers +
    // users do. The label must still resolve to the peer's name, not "Unknown".
    mockStore({
      streams: [],
      users: [{ id: "usr_peer", name: "Ada Lovelace" }],
      dmPeers: [{ streamId: "stream_dm", userId: "usr_peer" }],
    })

    const { getByText, queryByText } = mount(makeView({ streamId: "stream_dm" }))

    expect(getByText("Ada Lovelace")).toBeTruthy()
    expect(queryByText("Unknown")).toBeNull()
  })

  it("renders a channel with its # slug from the streams cache", () => {
    mockStore({
      streams: [{ id: "stream_ch", type: "channel", slug: "general", displayName: null }],
    })

    const { getByText } = mount(makeView({ streamId: "stream_ch" }))

    expect(getByText("#general")).toBeTruthy()
  })

  it("deep-links a conversation-origin row into the conversation panel", () => {
    mockStore({ streams: [{ id: "stream_ch", type: "channel", slug: "general", displayName: null }] })

    const { container } = mount(makeView({ streamId: "stream_ch", conversationId: "conv_1" }))
    const href = container.querySelector("a")?.getAttribute("href")

    expect(href).toBe(`/w/${WORKSPACE_ID}/board?panel=conv:conv_1&m=msg_1`)
  })

  it("keeps the stream permalink when there is no conversation origin", () => {
    mockStore({ streams: [{ id: "stream_ch", type: "channel", slug: "general", displayName: null }] })

    const { container } = mount(makeView({ streamId: "stream_ch", conversationId: null }))
    const href = container.querySelector("a")?.getAttribute("href")

    expect(href).toBe(`/w/${WORKSPACE_ID}/s/stream_ch?m=msg_1`)
  })

  it("falls back to the snapshot stream name when the cache lookup misses", () => {
    mockStore({ streams: [], users: [], dmPeers: [] })

    const { getByText } = mount(
      makeView({ streamId: "stream_gone", message: { ...makeView().message!, streamName: "Legacy Stream" } })
    )

    expect(getByText("Legacy Stream")).toBeTruthy()
  })

  it("falls back to Unknown when neither cache nor snapshot resolves", () => {
    mockStore({ streams: [], users: [], dmPeers: [] })

    const { getByText } = mount(
      makeView({ streamId: "stream_gone", message: { ...makeView().message!, streamName: null } })
    )

    expect(getByText("Unknown")).toBeTruthy()
  })
})

describe("SavedItem standalone to-dos", () => {
  it("renders the title as the main line with no stream eyebrow or link", () => {
    mockStore()
    const { getByText, queryByText, container } = mount(
      makeView({ messageId: null, streamId: null, message: null, title: "Call the landlord" })
    )

    expect(getByText("Call the landlord")).toBeTruthy()
    expect(queryByText("Saved from")).toBeNull()
    // No source message — the content area must not be a navigation link.
    expect(container.querySelector("a")).toBeNull()
  })

  it("renders the note under the title when present", () => {
    mockStore()
    const { getByText } = mount(
      makeView({
        messageId: null,
        streamId: null,
        message: null,
        title: "Renew lease",
        note: "Landlord wants an answer by Friday",
      })
    )

    expect(getByText("Landlord wants an answer by Friday")).toBeTruthy()
  })
})

describe("SavedItem note on message-anchored rows", () => {
  it("renders the note alongside the message preview", () => {
    mockStore()
    const { getByText, getByRole } = mount(makeView({ note: "context I added later 🎉" }))

    expect(getByText("hello there")).toBeTruthy()
    expect(getByText("context I added later", { exact: false })).toBeTruthy()
    expect(getByRole("img", { name: "🎉" })).toBeTruthy()
  })
})

describe("SavedItem preview (E2EE-16)", () => {
  it("renders an 'Encrypted message' placeholder for a saved E2E message", () => {
    mockStore()
    const { getByText, queryByText } = mount(
      makeView({ message: { ...makeView().message!, contentMarkdown: E2E_PLACEHOLDER_CONTENT_MARKDOWN } })
    )

    expect(textWithEmoji(getByText("Encrypted message", { exact: false }))).toBe("🔒 Encrypted message")
    // The invisible zero-width placeholder is never rendered as the body.
    expect(queryByText(E2E_PLACEHOLDER_CONTENT_MARKDOWN)).toBeNull()
  })

  it("renders the plaintext body for a normal saved message", () => {
    mockStore()
    const { getByText } = mount(makeView({ message: { ...makeView().message!, contentMarkdown: "hello there" } }))
    expect(getByText("hello there")).toBeTruthy()
  })
})
