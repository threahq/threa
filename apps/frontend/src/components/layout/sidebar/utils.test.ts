import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import {
  AuthorTypes,
  StreamTypes,
  Visibilities,
  type AuthorType,
  type StreamWithPreview,
  type Visibility,
} from "@threahq/types"
import { sidebarHiddenStreamIds } from "@/lib/streams"
import type { StreamItemData } from "./types"
import {
  buildVirtualDmDrafts,
  calculateUrgency,
  categorizeStream,
  isSidebarStreamVisible,
  isUnreadStream,
  sidebarTreeRootId,
  sortStreamsStatic,
  truncateContent,
} from "./utils"

function makeStream(overrides: Partial<StreamWithPreview> = {}): StreamWithPreview {
  return {
    id: "stream_1",
    workspaceId: "workspace_1",
    type: StreamTypes.DM,
    displayName: "Pierre",
    slug: null,
    description: null,
    visibility: Visibilities.PRIVATE,
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    archivedAt: null,
    lastMessagePreview: null,
    ...overrides,
  }
}

describe("calculateUrgency", () => {
  function streamWith(authorType: AuthorType | null) {
    return { lastMessagePreview: authorType ? { authorType } : null }
  }

  it("returns quiet when muted regardless of unread/mentions", () => {
    expect(calculateUrgency(streamWith("user"), 5, 3, true)).toBe("quiet")
  })

  it("prioritizes mentions ahead of any author signal", () => {
    expect(calculateUrgency(streamWith(AuthorTypes.PERSONA), 2, 1, false)).toBe("mentions")
  })

  it("returns ai for unread persona activity", () => {
    expect(calculateUrgency(streamWith(AuthorTypes.PERSONA), 1, 0, false)).toBe("ai")
  })

  it("returns activity for unread human activity", () => {
    expect(calculateUrgency(streamWith(AuthorTypes.USER), 1, 0, false)).toBe("activity")
  })

  it("surfaces activity when a notification landed but unread was missed", () => {
    expect(calculateUrgency(streamWith("user"), 0, 0, false, 2)).toBe("activity")
  })

  it("prefers mentions over the activity fallback", () => {
    expect(calculateUrgency(streamWith("user"), 0, 1, false, 2)).toBe("mentions")
  })

  it("stays quiet when muted even with pending activity", () => {
    expect(calculateUrgency(streamWith("user"), 0, 0, true, 2)).toBe("quiet")
  })
})

describe("categorizeStream", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-04-05T12:00:00Z"))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("puts mentioned streams in 'important'", () => {
    expect(categorizeStream(makeStream(), 3, "mentions")).toBe("important")
  })

  it("keeps unread streams in 'recent' even when the cached preview is older than 7 days", () => {
    const stream = makeStream({
      lastMessagePreview: {
        authorId: "user_2",
        authorType: "user",
        content: "hello",
        createdAt: "2026-03-01T12:00:00Z",
      },
    })
    expect(categorizeStream(stream, 3, "activity")).toBe("recent")
  })

  it("promotes activity-only streams to 'recent' even when the cached preview is stale", () => {
    const stream = makeStream({
      lastMessagePreview: {
        authorId: "persona_1",
        authorType: AuthorTypes.PERSONA,
        content: "hello",
        createdAt: "2026-03-01T12:00:00Z",
      },
    })
    expect(categorizeStream(stream, 0, "ai", 2)).toBe("recent")
  })

  it("does not promote muted streams with unreads into 'recent'", () => {
    const stream = makeStream({ lastMessagePreview: null })
    expect(categorizeStream(stream, 5, "quiet")).toBe("other")
  })
})

describe("isUnreadStream", () => {
  it("should not count a stream as unread when it is muted with unread messages", () => {
    expect({
      muted: isUnreadStream({ urgency: "quiet" }, 5),
      active: isUnreadStream({ urgency: "activity" }, 5),
    }).toEqual({ muted: false, active: true })
  })
})

describe("sidebarTreeRootId", () => {
  it("should root an aside at its host's root and leave a root stream without one", () => {
    const channel = makeStream({ id: "c_1" })
    const thread = makeStream({ id: "t_1", type: StreamTypes.THREAD, parentStreamId: "c_1", rootStreamId: "c_1" })
    const streamsById = new Map([channel, thread].map((stream) => [stream.id, stream]))
    const asideOn = (parentStreamId: string) => makeStream({ id: "a_1", type: StreamTypes.ASIDE, parentStreamId })

    expect({
      channel: sidebarTreeRootId(channel, streamsById),
      thread: sidebarTreeRootId(thread, streamsById),
      asideOnChannel: sidebarTreeRootId(asideOn("c_1"), streamsById),
      asideOnThread: sidebarTreeRootId(asideOn("t_1"), streamsById),
      asideOnUnknownHost: sidebarTreeRootId(asideOn("c_gone"), streamsById),
    }).toEqual({
      channel: null,
      thread: "c_1",
      asideOnChannel: "c_1",
      asideOnThread: "c_1",
      asideOnUnknownHost: "c_gone",
    })
  })
})

describe("isSidebarStreamVisible", () => {
  const memberStreamIds = new Set(["stream_member"])
  const archivedStreamIds = new Set(["stream_archived_root", "stream_sealed_thread"])
  const hiddenStreamIds = sidebarHiddenStreamIds([
    makeStream({ id: "stream_aside", type: StreamTypes.ASIDE, parentStreamId: "stream_active_root" }),
    makeStream({ id: "stream_nested_doc", type: StreamTypes.DOC, parentStreamId: "stream_active_root" }),
    makeStream({ id: "stream_aside_thread", type: StreamTypes.THREAD, rootStreamId: "stream_aside" }),
    makeStream({ id: "stream_active_root" }),
  ])

  it("hides a thread sealed by an archived ancestor (the sealed set carries the chain verdict)", () => {
    const thread = makeStream({
      id: "stream_sealed_thread",
      type: StreamTypes.THREAD,
      rootStreamId: "stream_active_root",
      visibility: Visibilities.PRIVATE,
    })
    expect(isSidebarStreamVisible(thread, memberStreamIds, archivedStreamIds, hiddenStreamIds)).toBe(false)
  })

  it("should show an aside but hide a thread inside it and a nested doc", () => {
    const visible = (stream: Parameters<typeof makeStream>[0]) =>
      isSidebarStreamVisible(
        makeStream({ visibility: Visibilities.PRIVATE, ...stream }),
        memberStreamIds,
        archivedStreamIds,
        hiddenStreamIds
      )
    expect({
      aside: visible({ id: "stream_aside", type: StreamTypes.ASIDE }),
      asideThread: visible({ id: "stream_aside_thread", type: StreamTypes.THREAD }),
      nestedDoc: visible({ id: "stream_nested_doc", type: StreamTypes.DOC }),
    }).toEqual({ aside: true, asideThread: false, nestedDoc: false })
  })

  it("hides a public stream the viewer is not a member of", () => {
    const stream = makeStream({ id: "stream_other", visibility: Visibilities.PUBLIC })
    expect(isSidebarStreamVisible(stream, memberStreamIds, archivedStreamIds, hiddenStreamIds)).toBe(false)
  })

  it("should treat a guest_public stream like a public one when the viewer is or is not a member", () => {
    const verdict = (visibility: Visibility) => ({
      member: isSidebarStreamVisible(
        makeStream({ id: "stream_member", visibility }),
        memberStreamIds,
        archivedStreamIds,
        hiddenStreamIds
      ),
      nonMember: isSidebarStreamVisible(
        makeStream({ id: "stream_other", visibility }),
        memberStreamIds,
        archivedStreamIds,
        hiddenStreamIds
      ),
    })
    expect(verdict(Visibilities.GUEST_PUBLIC)).toEqual(verdict(Visibilities.PUBLIC))
  })
})

describe("buildVirtualDmDrafts", () => {
  const workspaceUsers = [
    { id: "user_self", name: "Me" },
    { id: "user_pierre", name: "Pierre" },
    { id: "user_anna", name: "Anna" },
  ]
  const baseArgs = {
    workspaceId: "workspace_1",
    currentUserId: "user_self",
    workspaceUsers,
    dmPeerUserIds: [] as string[],
    isDmOpen: () => true,
  }

  it("synthesizes a draft per member without a DM, excluding self", () => {
    const drafts = buildVirtualDmDrafts(baseArgs)
    expect(drafts.map((d) => d.dmPeerUserId)).toEqual(["user_anna", "user_pierre"])
    expect(drafts.every((d) => d.type === StreamTypes.DM)).toBe(true)
  })

  it("should keep a draft for an open peer and drop one for a peer whose DM the guest DM policy closes", () => {
    const drafts = buildVirtualDmDrafts({
      ...baseArgs,
      isDmOpen: (peerUserId) => peerUserId !== "user_pierre",
    })
    expect(drafts.map((d) => d.dmPeerUserId)).toEqual(["user_anna"])
  })
})

describe("sortStreamsStatic", () => {
  function makeItem(overrides: Partial<StreamItemData> & { id: string }): StreamItemData {
    return {
      ...makeStream({ createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" }),
      urgency: "quiet",
      section: "other",
      treeRootId: null,
      ...overrides,
    }
  }

  it("orders non-channel streams by joinedAt descending", () => {
    const a = makeItem({ id: "a" })
    const b = makeItem({ id: "b" })
    const joinedAtByStreamId = new Map([
      ["a", "2026-01-01T00:00:00Z"],
      ["b", "2026-02-01T00:00:00Z"],
    ])

    expect(sortStreamsStatic([a, b], joinedAtByStreamId).map((s) => s.id)).toEqual(["b", "a"])
  })

  it("orders channels alphabetically by display name, ignoring joinedAt", () => {
    const beta = makeItem({ id: "ch_beta", type: StreamTypes.CHANNEL, slug: "beta" })
    const alpha = makeItem({ id: "ch_alpha", type: StreamTypes.CHANNEL, slug: "alpha" })
    const joinedAtByStreamId = new Map([
      ["ch_beta", "2026-01-01T00:00:00Z"],
      ["ch_alpha", "2026-02-01T00:00:00Z"],
    ])

    expect(sortStreamsStatic([beta, alpha], joinedAtByStreamId).map((s) => s.id)).toEqual(["ch_alpha", "ch_beta"])
  })
})

describe("truncateContent", () => {
  it("cuts on code points, never mid-emoji", () => {
    const out = truncateContent(`${"a".repeat(39)}😀 rest`, 40)
    expect(out).toBe(`${"a".repeat(39)}😀...`)
    expect([...out].every((c) => c.codePointAt(0)! < 0xd800 || c.codePointAt(0)! > 0xdfff)).toBe(true)
  })
})
