import { describe, expect, it } from "bun:test"
import { WORKSPACE_PERMISSION_SCOPES, Visibilities, StreamTypes } from "@threahq/types"
import {
  resolveDeliveryGroups,
  permissionGroupsForRole,
  permissionGroup,
  streamGroup,
  docReadersGroup,
  userGroup,
  BROWSE_GROUP,
  WORKSPACE_GROUP,
} from "./delivery-groups"
import type { OutboxEvent, OutboxEventType } from "./repository"

function event<T extends OutboxEventType>(eventType: T, payload: Record<string, unknown>): OutboxEvent<T> {
  return { id: 1n, eventType, payload, createdAt: new Date() } as unknown as OutboxEvent<T>
}

const MEMBERS_WRITE_GROUP = permissionGroup(WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)
const WORKSPACE_ADMIN_GROUP = permissionGroup(WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)

/** The workspace-wide groups an open stream's events reach, by the stream's visibility. */
const OPEN_AUDIENCE = {
  [Visibilities.PUBLIC]: [BROWSE_GROUP],
  [Visibilities.GUEST_PUBLIC]: [WORKSPACE_GROUP],
  [Visibilities.PRIVATE]: [],
} as const
const VISIBILITIES = [Visibilities.PUBLIC, Visibilities.GUEST_PUBLIC, Visibilities.PRIVATE] as const

describe("resolveDeliveryGroups — stream:created thread routing", () => {
  it("routes to the parent's stream group named by the created thread", () => {
    const groups = resolveDeliveryGroups(
      event("stream:created", {
        workspaceId: "ws_1",
        streamId: "stream_thread",
        stream: {
          id: "stream_thread",
          type: StreamTypes.THREAD,
          parentAnchorId: "msg_1",
          parentStreamId: "stream_parent",
        },
      })
    )
    expect(groups).toEqual([streamGroup("stream_parent")])
  })
})

describe("resolveDeliveryGroups — docs", () => {
  for (const visibility of VISIBILITIES) {
    it(`should route a created top-level ${visibility} doc like a channel`, () => {
      const groups = resolveDeliveryGroups(
        event("stream:created", {
          workspaceId: "ws_1",
          streamId: "stream_doc",
          stream: {
            id: "stream_doc",
            type: StreamTypes.DOC,
            parentAnchorId: null,
            parentStreamId: null,
            visibility,
            createdBy: "usr_creator",
          },
        })
      )
      expect(groups).toEqual([...OPEN_AUDIENCE[visibility], userGroup("usr_creator")])
    })
  }

  it("should reach the doc's grant-only readers with its own content and lifecycle but not its threads when the stream is a doc", () => {
    const doc = {
      id: "stream_doc",
      type: StreamTypes.DOC,
      visibility: Visibilities.PRIVATE,
      rootStreamId: "stream_host",
    }
    const channel = { id: "stream_1", type: StreamTypes.CHANNEL, visibility: Visibilities.PRIVATE, rootStreamId: null }
    const route = (eventType: OutboxEventType, payload: Record<string, unknown>) =>
      resolveDeliveryGroups(event(eventType, { workspaceId: "ws_1", ...payload }))
    expect({
      docUpdated: route("stream:updated", { streamId: doc.id, stream: doc }),
      docRenamed: route("stream:display_name_updated", {
        streamId: doc.id,
        displayName: "Plan",
        visibility: Visibilities.PRIVATE,
        streamType: StreamTypes.DOC,
        source: "generated",
        revision: 1,
      }),
      docArchived: route("stream:archived", { streamId: doc.id, stream: doc, threadStreamIds: [] }),
      docUnarchived: route("stream:unarchived", { streamId: doc.id, stream: doc, threadStreamIds: [] }),
      channelUpdated: route("stream:updated", { streamId: channel.id, stream: channel }),
      channelArchived: route("stream:archived", { streamId: channel.id, stream: channel, threadStreamIds: [] }),
      sectionThreadUpdated: route("thread:updated", { streamId: doc.id, threadId: "stream_thread" }),
      sectionThreadCreated: route("stream:created", {
        streamId: "stream_thread",
        stream: {
          id: "stream_thread",
          type: StreamTypes.THREAD,
          parentAnchorId: "block_1",
          parentStreamId: doc.id,
          visibility: Visibilities.PRIVATE,
          createdBy: "usr_1",
        },
      }),
    }).toEqual({
      docUpdated: [BROWSE_GROUP, streamGroup(doc.id), docReadersGroup(doc.id)],
      docRenamed: [streamGroup(doc.id), docReadersGroup(doc.id)],
      docArchived: [streamGroup(doc.id), docReadersGroup(doc.id)],
      docUnarchived: [streamGroup(doc.id), docReadersGroup(doc.id)],
      channelUpdated: [BROWSE_GROUP, streamGroup(channel.id)],
      channelArchived: [streamGroup(channel.id)],
      sectionThreadUpdated: [streamGroup(doc.id)],
      sectionThreadCreated: [streamGroup(doc.id)],
    })
  })
})

describe("resolveDeliveryGroups — stream:created audience", () => {
  for (const visibility of VISIBILITIES) {
    it(`should reach the open audience and the creator when the channel is ${visibility}`, () => {
      const groups = resolveDeliveryGroups(
        event("stream:created", {
          workspaceId: "ws_1",
          streamId: "stream_1",
          stream: { id: "stream_1", type: StreamTypes.CHANNEL, visibility, createdBy: "usr_creator" },
        })
      )
      expect(groups).toEqual([...OPEN_AUDIENCE[visibility], userGroup("usr_creator")])
    })
  }
})

describe("resolveDeliveryGroups — stream:updated audience", () => {
  const route = (visibility: string) =>
    resolveDeliveryGroups(
      event("stream:updated", { workspaceId: "ws_1", streamId: "stream_1", stream: { id: "stream_1", visibility } })
    )

  it("should keep guests out of the workspace-wide delivery when the channel is private", () => {
    expect(route(Visibilities.PRIVATE)).toEqual([BROWSE_GROUP, streamGroup("stream_1")])
  })

  it("should keep guests out of the workspace-wide delivery when a thread carries a guest_public copy", () => {
    expect(
      resolveDeliveryGroups(
        event("stream:updated", {
          workspaceId: "ws_1",
          streamId: "stream_thread",
          stream: { id: "stream_thread", visibility: Visibilities.GUEST_PUBLIC, rootStreamId: "stream_1" },
        })
      )
    ).toEqual([BROWSE_GROUP, streamGroup("stream_thread")])
  })
})

describe("resolveDeliveryGroups — workspace people and guest-safe events", () => {
  it("should reach browsers and the owner only when the bot is personal", () => {
    for (const eventType of ["bot:created", "bot:updated"] as const) {
      expect(
        resolveDeliveryGroups(
          event(eventType, { workspaceId: "ws_1", bot: { type: "personal", ownerUserId: "usr_owner" } })
        )
      ).toEqual([BROWSE_GROUP, userGroup("usr_owner")])
    }
  })
})

describe("resolveDeliveryGroups — invitation events", () => {
  const invitationEvents = [
    "invitation:sent",
    "invitation:accepted",
    "invitation:revoked",
    "invitation:link-created",
    "invitation:link-claimed",
  ] as const

  for (const eventType of invitationEvents) {
    it(`scopes ${eventType} to members:write, never the workspace`, () => {
      const groups = resolveDeliveryGroups(event(eventType, { workspaceId: "ws_1", invitationId: "inv_1" }))
      expect(groups).toEqual([MEMBERS_WRITE_GROUP])
      expect(groups).not.toContain("workspace")
    })
  }
})

describe("resolveDeliveryGroups — enclave re-wrap nudges", () => {
  it("routes the socket nudge to the owner only — only they can re-wrap", () => {
    const groups = resolveDeliveryGroups(
      event("e2e:rewrap_needed", { workspaceId: "ws_1", targetUserId: "usr_owner", rootStreamId: "stream_1" })
    )
    expect(groups).toEqual([userGroup("usr_owner")])
    expect(groups).not.toContain("workspace")
  })
})

describe("resolveDeliveryGroups — agent sessions", () => {
  it("routes thread lifecycle events to the thread and its access root", () => {
    expect(
      resolveDeliveryGroups(
        event("agent_session:started", {
          workspaceId: "ws_1",
          streamId: "stream_thread",
          rootStreamId: "stream_root",
          event: {},
        })
      )
    ).toEqual([streamGroup("stream_thread"), streamGroup("stream_root")])
  })
})

describe("resolveDeliveryGroups — agent_config:updated (user-scoped-personas)", () => {
  it("routes a personal persona's update to its owner's room only, never the workspace", () => {
    const groups = resolveDeliveryGroups(
      event("agent_config:updated", {
        workspaceId: "ws_1",
        agentId: "persona_personal_1",
        persona: { id: "persona_personal_1", kind: "personal", ownerUserId: "usr_owner" },
      })
    )
    expect(groups).toEqual([userGroup("usr_owner")])
    expect(groups).not.toContain(WORKSPACE_GROUP)
  })
})

describe("resolveDeliveryGroups — board exclusions (hide & mute)", () => {
  it("routes a hide change to the viewer's user group only, never the workspace", () => {
    const groups = resolveDeliveryGroups(
      event("board:conversation_hide_changed", {
        workspaceId: "ws_1",
        targetUserId: "usr_1",
        conversationId: "conv_1",
        active: true,
        hiddenAt: "2026-07-05T00:00:00.000Z",
      })
    )
    expect(groups).toEqual([userGroup("usr_1")])
    expect(groups).not.toContain("workspace")
  })
})

describe("resolveDeliveryGroups — conversation events (board liveness)", () => {
  for (const visibility of VISIBILITIES) {
    it(`should reach the stream and the open audience when a conversation is created in a ${visibility} channel`, () => {
      const groups = resolveDeliveryGroups(
        event("conversation:created", {
          workspaceId: "ws_1",
          streamId: "stream_1",
          conversationId: "conv_1",
          streamVisibility: visibility,
        })
      )
      expect(groups).toEqual([streamGroup("stream_1"), ...OPEN_AUDIENCE[visibility]])
    })
  }

  it("keeps a private-channel conversation:updated scoped to the stream's members (INV-62)", () => {
    const groups = resolveDeliveryGroups(
      event("conversation:updated", {
        workspaceId: "ws_1",
        streamId: "stream_priv",
        conversationId: "conv_1",
        streamVisibility: Visibilities.PRIVATE,
      })
    )
    expect(groups).toEqual([streamGroup("stream_priv")])
    expect(groups).not.toContain(WORKSPACE_GROUP)
  })
})

describe("resolveDeliveryGroups — call ring lifecycle", () => {
  it("routes call:invitation_created to the invitee's user room only", () => {
    const groups = resolveDeliveryGroups(
      event("call:invitation_created", {
        workspaceId: "ws_1",
        targetUserId: "usr_invitee",
        attemptId: "callinv_1",
        callId: "call_1",
        streamId: "stream_dm",
        inviter: { id: "usr_caller", name: "Ada" },
        mode: "video",
        expiresAt: "2026-07-19T12:00:45.000Z",
      })
    )
    expect(groups).toEqual([userGroup("usr_invitee")])
    expect(groups).not.toContain(WORKSPACE_GROUP)
  })
})

describe("resolveDeliveryGroups — stream:message_count", () => {
  const count = (payload: Record<string, unknown>) =>
    new Set(
      resolveDeliveryGroups(
        event("stream:message_count", { workspaceId: "ws_1", messageCount: 3, messageCountRevision: 3, ...payload })
      )
    )

  it("keeps a private thread's count to its own room and its root's room", () => {
    expect(
      count({ streamId: "stream_t", rootStreamId: "stream_root", streamVisibility: Visibilities.PRIVATE })
    ).toEqual(new Set([streamGroup("stream_t"), streamGroup("stream_root")]))
  })
})

describe("resolveDeliveryGroups — call lifecycle (roadmap 1.4)", () => {
  for (const eventType of ["stream:call_started", "stream:call_ended"] as const) {
    it(`should fan ${eventType} to the stream room, browsers and each member when the channel is public`, () => {
      const groups = resolveDeliveryGroups(
        event(eventType, {
          workspaceId: "ws_1",
          streamId: "stream_pub",
          callId: "call_1",
          streamVisibility: Visibilities.PUBLIC,
          memberUserIds: ["usr_a", "usr_b"],
          event: { id: "evt_1" },
        })
      )
      expect(groups).toEqual([streamGroup("stream_pub"), BROWSE_GROUP, userGroup("usr_a"), userGroup("usr_b")])
    })

    it(`fans ${eventType} on a PRIVATE/DM stream to the stream room AND each member's user room, never workspace-wide`, () => {
      const groups = resolveDeliveryGroups(
        event(eventType, {
          workspaceId: "ws_1",
          streamId: "stream_dm",
          callId: "call_1",
          streamVisibility: Visibilities.PRIVATE,
          memberUserIds: ["usr_a", "usr_b"],
          event: { id: "evt_1" },
        })
      )
      expect(new Set(groups)).toEqual(new Set([streamGroup("stream_dm"), userGroup("usr_a"), userGroup("usr_b")]))
      // A private stream name/call must never leak to the whole workspace.
      expect(groups).not.toContain(WORKSPACE_GROUP)
    })
  }
})

describe("permissionGroupsForRole", () => {
  it("grants the members:write, admin and browse delivery groups to admins and owners", () => {
    expect(permissionGroupsForRole("admin")).toEqual([MEMBERS_WRITE_GROUP, WORKSPACE_ADMIN_GROUP, BROWSE_GROUP])
    expect(permissionGroupsForRole("owner")).toEqual([MEMBERS_WRITE_GROUP, WORKSPACE_ADMIN_GROUP, BROWSE_GROUP])
  })

  it("grants no permission delivery groups to guests", () => {
    expect(permissionGroupsForRole("guest")).toEqual([])
  })
})

describe("resolveDeliveryGroups — stream connections", () => {
  const payload = {
    workspaceId: "ws_1",
    streamId: "stream_1",
    adminMemberUserIds: ["usr_admin_a", "usr_admin_b"],
    connection: { id: "sconn_1" },
  }

  it("should reach only the admins in the channel when it is private", () => {
    const groups = resolveDeliveryGroups(
      event("stream_connection:updated", { ...payload, streamVisibility: Visibilities.PRIVATE })
    )
    expect(groups).toEqual([userGroup("usr_admin_a"), userGroup("usr_admin_b")])
  })
})

describe("resolveDeliveryGroups — stream archive lifecycle", () => {
  it("routes stream:archived to the root room and every descendant thread room", () => {
    const groups = resolveDeliveryGroups(
      event("stream:archived", {
        workspaceId: "ws_1",
        streamId: "stream_root",
        stream: { id: "stream_root" },
        threadStreamIds: ["stream_thread_a", "stream_thread_b"],
      })
    )
    expect(groups).toEqual([streamGroup("stream_root"), streamGroup("stream_thread_a"), streamGroup("stream_thread_b")])
  })
})

describe("resolveDeliveryGroups — memo:updated", () => {
  // The event carries a memo's card content to the streams that cite it, and
  // the server decided per room which of those may see it. Routing is driven by
  // the STREAM_SCOPED_EVENTS list, not by the payload's shape, so an event whose
  // type is missing from that list falls through to the whole-workspace group —
  // handing the content to every member regardless of stream access, and
  // undoing the per-room gate at the point of delivery. The outbox-row tests
  // cannot see this: the rows are correct either way.
  it("delivers only to the citing stream, never the whole workspace", () => {
    const groups = resolveDeliveryGroups(
      event("memo:updated", {
        workspaceId: "ws_1",
        streamId: "stream_citing",
        memoId: "memo_1",
        summary: {
          memoId: "memo_1",
          title: "Launch in June",
          knowledgeType: "decision",
          memoType: "conversation",
          tags: [],
          updatedAt: "2026-07-31T10:00:00.000Z",
        },
      })
    )

    expect(groups).toEqual([streamGroup("stream_citing")])
    expect(groups).not.toContain(WORKSPACE_GROUP)
  })
})

describe("resolveDeliveryGroups — memo:created", () => {
  // Same blindness as memo:updated above, one event earlier: this one announces
  // that a memo exists at all, and every payload is copied into `sync_log` and
  // replayed on catch-up for weeks — so a workspace group here is a standing
  // record of every capture, readable by members with no access to the stream
  // it came from. The outbox row is identical either way.
  it("delivers only to the memo's source stream, never the whole workspace", () => {
    const groups = resolveDeliveryGroups(
      event("memo:created", { workspaceId: "ws_1", streamId: "stream_source", memoId: "memo_1" })
    )

    expect(groups).toEqual([streamGroup("stream_source")])
    expect(groups).not.toContain(WORKSPACE_GROUP)
  })

  // save_memo can file a `user`-scoped memo from a shared stream. Its owner is
  // the only one who will ever see it, so the room must not even learn it exists.
  it("delivers a user-scoped memo to its owner instead of the source stream", () => {
    const groups = resolveDeliveryGroups(
      event("memo:created", {
        workspaceId: "ws_1",
        streamId: "stream_source",
        memoId: "memo_1",
        scopeUserId: "usr_owner",
      })
    )

    expect(groups).toEqual([userGroup("usr_owner")])
  })
})

describe("resolveDeliveryGroups — fallthrough", () => {
  it("should route to browsers only when an event type has no explicit branch", () => {
    expect(resolveDeliveryGroups(event("unrouted:test" as OutboxEventType, { workspaceId: "ws_1" }))).toEqual([
      BROWSE_GROUP,
    ])
  })
})
