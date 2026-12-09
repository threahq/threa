import { describe, it, expect, vi } from "vitest"
import {
  containsCodeBlock,
  getVisibleActions,
  groupVisibleActions,
  messageActions,
  type MessageActionContext,
} from "./message-actions"

function createContext(overrides: Partial<MessageActionContext> = {}): MessageActionContext {
  return {
    contentMarkdown: "# Hello\n\nThis is **bold** and `code`.",
    actorType: "user",
    getReplyUrl: () => "/panel/draft:stream_1:msg_1",
    ...overrides,
  }
}

describe("getVisibleActions", () => {
  it("should return reply-in-thread and the copy entries for user messages", () => {
    const actions = getVisibleActions(createContext())
    const ids = actions.map((a) => a.id)

    expect(ids).toEqual(["reply-in-thread", "copy-as-markdown", "copy-as-plain-text"])
  })

  it("should include show-trace for persona messages with sessionId and getTraceUrl", () => {
    const actions = getVisibleActions(
      createContext({
        actorType: "persona",
        sessionId: "session_123",
        getTraceUrl: () => "/trace/session_123",
      })
    )
    const ids = actions.map((a) => a.id)

    expect(ids).toEqual(["show-trace", "reply-in-thread", "copy-as-markdown", "copy-as-plain-text"])
  })

  it("should not include show-trace for user messages", () => {
    const actions = getVisibleActions(createContext({ sessionId: "session_123", getTraceUrl: () => "/trace/x" }))
    const ids = actions.map((a) => a.id)

    expect(ids).not.toContain("show-trace")
  })

  it("should not include reply-in-thread when viewing as thread parent", () => {
    const actions = getVisibleActions(createContext({ isThreadParent: true }))
    const ids = actions.map((a) => a.id)

    expect(ids).not.toContain("reply-in-thread")
    expect(ids).toEqual(["copy-as-markdown", "copy-as-plain-text"])
  })

  it("should not include reply-in-thread while the row still awaits its server id", () => {
    const ids = getVisibleActions(createContext({ awaitingServerId: true })).map((action) => action.id)

    expect(ids).not.toContain("reply-in-thread")
  })

  describe("edit action visibility", () => {
    it("should show edit action when author matches current user", () => {
      const actions = getVisibleActions(
        createContext({ authorId: "member_1", currentUserId: "member_1", onEdit: () => {} })
      )

      expect(actions.find((a) => a.id === "edit-message")).toBeDefined()
    })

    it("should not show edit action when author differs from current user", () => {
      const actions = getVisibleActions(createContext({ authorId: "member_1", currentUserId: "member_2" }))

      expect(actions.find((a) => a.id === "edit-message")).toBeUndefined()
    })

    it("should not show edit action for own messages in an E2E stream (E2EE-1)", () => {
      const actions = getVisibleActions(
        createContext({ authorId: "member_1", currentUserId: "member_1", e2eEnabled: true, onEdit: () => {} })
      )

      expect(actions.find((a) => a.id === "edit-message")).toBeUndefined()
    })
  })

  it("should not offer reply in conversation when the row's stream is encrypted", () => {
    const offersReply = (e2eEnabled: boolean) =>
      getVisibleActions(createContext({ e2eEnabled, onReplyInConversation: () => {} })).some(
        (action) => action.id === "reply-in-conversation"
      )

    expect({ plaintext: offersReply(false), encrypted: offersReply(true) }).toEqual({
      plaintext: true,
      encrypted: false,
    })
  })

  describe("see revisions action visibility", () => {
    it("should show see-revisions when message has editedAt", () => {
      const actions = getVisibleActions(createContext({ editedAt: "2026-02-17T12:00:00Z" }))

      expect(actions.find((a) => a.id === "see-revisions")).toBeDefined()
    })
  })

  describe("delete action visibility", () => {
    it("should show delete action when author matches current user", () => {
      const actions = getVisibleActions(
        createContext({ authorId: "member_1", currentUserId: "member_1", onDelete: () => {} })
      )

      const deleteAction = actions.find((a) => a.id === "delete-message")
      expect(deleteAction).toBeDefined()
      expect(deleteAction!.variant).toBe("destructive")
    })

    it("should not show delete action when author differs from current user", () => {
      const actions = getVisibleActions(createContext({ authorId: "member_1", currentUserId: "member_2" }))

      expect(actions.find((a) => a.id === "delete-message")).toBeUndefined()
    })
  })

  describe("action ordering for own messages", () => {
    it("should place edit before copy and delete after copy", () => {
      const actions = getVisibleActions(
        createContext({ authorId: "member_1", currentUserId: "member_1", onEdit: () => {}, onDelete: () => {} })
      )

      const ids = actions.map((a) => a.id)
      const editIdx = ids.indexOf("edit-message")
      const copyIdx = ids.indexOf("copy-as-markdown")
      const deleteIdx = ids.indexOf("delete-message")

      expect(editIdx).toBeLessThan(copyIdx)
      expect(deleteIdx).toBeGreaterThan(copyIdx)
    })
  })
})

describe("message action behaviors", () => {
  it("copy-as-markdown writes raw markdown to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    const action = messageActions.find((a) => a.id === "copy-as-markdown")!
    await action.action!(createContext({ contentMarkdown: "# Title\n\n**bold** text" }))

    expect(writeText).toHaveBeenCalledWith("# Title\n\n**bold** text")
  })

  it("copy-as-plain-text strips markdown before writing", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    const action = messageActions.find((a) => a.id === "copy-as-plain-text")!
    await action.action!(createContext({ contentMarkdown: "# Title\n\n**bold** and `code`" }))

    expect(writeText).toHaveBeenCalledWith("Title\n\nbold and code")
  })
})

describe("share action (modal)", () => {
  it("is the primary (default) entry in the share group when all three callbacks are present", () => {
    const ctx = createContext({
      onShare: () => {},
      onShareToRoot: () => {},
      onShareToParent: () => {},
    })
    const items = groupVisibleActions(getVisibleActions(ctx))
    const shareGroup = items.find((i) => i.kind === "group" && i.members[0]?.id === "share")
    expect(shareGroup).toBeDefined()
    if (shareGroup?.kind !== "group") throw new Error("expected group")
    expect(shareGroup.members.map((m) => m.id)).toEqual(["share", "share-to-root", "share-to-parent"])
  })
})

describe("mark-read-up-to-here action", () => {
  it("renders as its own row above the copy group (not part of it)", () => {
    const ctx = createContext({ onMarkReadUpToHere: () => {} })
    const items = groupVisibleActions(getVisibleActions(ctx))
    const markReadRow = items.find((i) => i.kind === "single" && i.action.id === "mark-read-up-to-here")
    expect(markReadRow).toBeDefined()
    const copyGroup = items.find((i) => i.kind === "group" && i.members[0]?.id === "copy-as-markdown")
    expect(copyGroup).toBeDefined()
  })
})

describe("mark-unread action", () => {
  it("sits directly after 'Mark as read' when both are present", () => {
    const ctx = createContext({ onMarkReadUpToHere: () => {}, onMarkUnread: () => {} })
    const ids = getVisibleActions(ctx).map((a) => a.id)
    expect(ids.indexOf("mark-unread")).toBe(ids.indexOf("mark-read-up-to-here") + 1)
  })
})

describe("copy-link action (surface-specific)", () => {
  it("writes the stream permalink when no conversationId is set", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    const action = messageActions.find((a) => a.id === "copy-link")!
    await action.action!(createContext({ messageId: "msg_1", workspaceId: "ws_1", streamId: "stream_1" }))

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/w/ws_1/s/stream_1?m=msg_1`)
  })

  it("writes a conversation-panel link when conversationId is set (board/conversation surface)", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })

    const action = messageActions.find((a) => a.id === "copy-link")!
    await action.action!(
      createContext({ messageId: "msg_1", workspaceId: "ws_1", streamId: "stream_1", conversationId: "conv_1" })
    )

    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/w/ws_1/board?panel=conv:conv_1&m=msg_1`)
  })
})

describe("groupVisibleActions", () => {
  it("returns single items for ungrouped actions and groups same-id ones", () => {
    const ctx = createContext()
    const items = groupVisibleActions(getVisibleActions(ctx))
    // No share/save/copy-link callbacks, so just reply + copy-as-markdown + copy-as-plain-text.
    // copy-as-markdown + copy-as-plain-text share groupId="copy" → one group.
    expect(items.map((i) => i.kind)).toEqual(["single", "group"])
    const reply = items[0]
    expect(reply.kind === "single" && reply.action.id).toBe("reply-in-thread")
    const copyGroup = items[1]
    if (copyGroup.kind !== "group") throw new Error("expected group")
    // Members include the default first.
    expect(copyGroup.members.map((m) => m.id)).toEqual(["copy-as-markdown", "copy-as-plain-text"])
  })

  it("groups save and reminder with save as the default when both are visible", () => {
    const ctx = createContext({ onToggleSave: () => {}, onRequestReminder: () => {} })
    const items = groupVisibleActions(getVisibleActions(ctx))
    const saveGroup = items.find((i) => i.kind === "group" && i.members[0]?.id === "save-message")
    expect(saveGroup).toBeDefined()
    if (saveGroup?.kind !== "group") throw new Error("expected save group")
    expect(saveGroup.members.map((m) => m.id)).toEqual(["save-message", "set-reminder"])
  })

  it("degrades to standalone reminder when the message is already saved", () => {
    const ctx = createContext({ isSaved: true, onToggleSave: () => {}, onRequestReminder: () => {} })
    const items = groupVisibleActions(getVisibleActions(ctx))
    expect(items.find((i) => i.kind === "group" && i.members[0]?.id === "save-message")).toBeUndefined()
    expect(items.find((i) => i.kind === "single" && i.action.id === "set-reminder")).toBeDefined()
    expect(items.find((i) => i.kind === "single" && i.action.id === "unsave-message")).toBeDefined()
  })

  it("degrades a single-member group to a single item (no chevron)", () => {
    // Only share-to-root visible, share-to-parent gone — group should collapse.
    const ctx = createContext({ onShareToRoot: () => {} })
    const items = groupVisibleActions(getVisibleActions(ctx))
    const shareItem = items.find((i) => i.kind === "single" && i.action.id === "share-to-root")
    expect(shareItem).toBeDefined()
    expect(items.find((i) => i.kind === "group" && i.members[0]?.id === "share-to-root")).toBeUndefined()
  })
})

describe("the settling pair", () => {
  const settlingCtx = createContext({
    viewInStream: { href: "/w/ws_1/s/stream_1?m=msg_1", label: "View in channel" },
    onKeepInConversation: vi.fn(),
    onNotThisTopic: vi.fn(),
  })

  it("shows exactly one picker entry on a settling row with a move target — the conversation surfaces suppress 'Move to sub-topic…' in favour of 'Not this topic…' (same icon, same dialog)", () => {
    // The full list, not a prefix: a duplicate would appear anywhere in it.
    const ids = getVisibleActions(settlingCtx).map((a) => a.id)

    expect(ids).toEqual([
      "keep-in-conversation",
      "not-this-topic",
      "view-in-stream",
      "reply-in-thread",
      "copy-as-markdown",
      "copy-as-plain-text",
    ])
  })

  it("hides both on a settled row, and hides 'Not this topic' on its own when the row has nowhere to go", () => {
    const settled = getVisibleActions(createContext()).map((a) => a.id)
    const noTarget = getVisibleActions(createContext({ onKeepInConversation: vi.fn() })).map((a) => a.id)

    expect({
      settled: settled.filter((id) => id === "keep-in-conversation" || id === "not-this-topic"),
      noTarget: noTarget.filter((id) => id === "keep-in-conversation" || id === "not-this-topic"),
    }).toEqual({ settled: [], noTarget: ["keep-in-conversation"] })
  })
})

describe("containsCodeBlock", () => {
  it("finds a code block nested anywhere in the body, and nothing in inline code", () => {
    const paragraph = { type: "paragraph", content: [{ type: "text", text: "x", marks: [{ type: "code" }] }] }
    const nested = { type: "doc", content: [{ type: "blockquote", content: [{ type: "codeBlock", content: [] }] }] }
    expect({
      nested: containsCodeBlock(nested),
      inlineOnly: containsCodeBlock({ type: "doc", content: [paragraph] }),
      missing: containsCodeBlock(undefined),
    }).toEqual({ nested: true, inlineOnly: false, missing: false })
  })
})
