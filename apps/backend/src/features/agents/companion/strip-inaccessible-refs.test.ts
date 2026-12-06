import { MemoRepository } from "@threahq/memory"
import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import { AttachmentSafetyStatuses, type JSONContent } from "@threahq/types"
import { MessageRepository } from "../../messaging"
import { AttachmentRepository, AttachmentReferenceRepository } from "../../attachments"
import { StreamRepository } from "../../streams"
import { stripInaccessibleAgentRefs } from "./strip-inaccessible-refs"

const pool = {} as any

function sharedMessageNode(streamId: string, messageId: string): JSONContent {
  return {
    type: "sharedMessage",
    attrs: { streamId, messageId, authorName: "Alice" },
  }
}

function quoteReplyNode(streamId: string, messageId: string, snippet: string): JSONContent {
  return {
    type: "quoteReply",
    attrs: {
      streamId,
      messageId,
      authorName: "Alice",
      authorId: "user_alice",
      actorType: "user",
      snippet,
    },
  }
}

function attachmentRefNode(id: string, filename = "diagram.png", mimeType = "image/png"): JSONContent {
  return {
    type: "attachmentReference",
    attrs: { id, filename, mimeType, sizeBytes: 100, status: "uploaded", imageIndex: 1, error: null },
  }
}

function memoEmbedNode(memoId: string, title = "Auth rewrite"): JSONContent {
  return { type: "memoEmbed", attrs: { memoId, title } }
}

function docEmbedNode(docId: string, title = "Roadmap"): JSONContent {
  return { type: "docEmbed", attrs: { docId, title } }
}

function paragraph(...children: JSONContent[]): JSONContent {
  return { type: "paragraph", content: children }
}

function doc(...children: JSONContent[]): JSONContent {
  return { type: "doc", content: children }
}

describe("stripInaccessibleAgentRefs", () => {
  afterEach(() => {
    mock.restore()
  })

  it("keeps refs whose source stream is in the agent's scope and resolves in the workspace", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_a", { id: "msg_a", streamId: "stream_a" } as any]])
    )
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([
      { id: "att_a", workspaceId: "ws_1", streamId: "stream_a", safetyStatus: AttachmentSafetyStatuses.CLEAN } as any,
    ])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_a", "stream_target"],
      contentJson: doc(sharedMessageNode("stream_a", "msg_a"), paragraph(attachmentRefNode("att_a"))),
    })

    expect(result.dropped).toEqual([])
    // Both refs survive in the cleaned tree.
    expect(JSON.stringify(result.contentJson)).toContain("msg_a")
    expect(JSON.stringify(result.contentJson)).toContain("att_a")
  })

  it("drops sharedMessage when the source message id resolves to nothing in the workspace", async () => {
    // INV-8 collapses cross-workspace ids and in-workspace deny into "not
    // found" — both surface as an empty map here.
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_a", "stream_target"],
      contentJson: doc(sharedMessageNode("stream_a", "msg_phantom")),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "sharedMessage",
      reason: "message-not-found",
      ids: { messageId: "msg_phantom" },
    })
    // The dropped node is removed from the tree.
    expect(JSON.stringify(result.contentJson)).not.toContain("msg_phantom")
    expect(JSON.stringify(result.contentJson)).not.toContain("sharedMessage")
  })

  it("drops sharedMessage when the source stream is outside the agent's scope", async () => {
    // The message exists in workspace, but the source stream is not in the
    // scope-restricted AgentAccessSpec reach (e.g. private channel msg from
    // a public-channel-invoked agent).
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_secret", { id: "msg_secret", streamId: "stream_private" } as any]])
    )
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(sharedMessageNode("stream_private", "msg_secret")),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "sharedMessage",
      reason: "stream-out-of-scope",
      ids: { messageId: "msg_secret", streamId: "stream_private" },
    })
  })

  it("drops sharedMessage when the message exists but in a different stream than the ref claims", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([["msg_a", { id: "msg_a", streamId: "stream_actual" } as any]])
    )
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_actual", "stream_claimed", "stream_target"],
      contentJson: doc(sharedMessageNode("stream_claimed", "msg_a")),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "sharedMessage",
      reason: "stream-mismatch",
    })
  })

  it("drops quotes whose message is unknown, same-stream included", async () => {
    const findSpy = spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: [],
      contentJson: doc(
        quoteReplyNode("stream_target", "msg_local", "local snippet"),
        quoteReplyNode("stream_other", "msg_phantom", "remote snippet"),
        paragraph({ type: "text", text: "prose" })
      ),
    })

    expect(findSpy.mock.calls[0]?.slice(1)).toEqual(["ws_1", ["msg_local", "msg_phantom"]])
    expect({ dropped: result.dropped, contentJson: result.contentJson }).toEqual({
      dropped: [
        {
          type: "quoteReply",
          reason: "message-not-found",
          ids: { messageId: "msg_local", streamId: "stream_target" },
        },
        {
          type: "quoteReply",
          reason: "message-not-found",
          ids: { messageId: "msg_phantom", streamId: "stream_other" },
        },
      ],
      contentJson: doc(paragraph({ type: "text", text: "prose" })),
    })
  })

  it("widens a non-verbatim rangeless quote to the whole source and leaves verbatim or pinned quotes alone", async () => {
    const sourceText = "We ship the migration on Friday after the freeze lifts."
    spyOn(MessageRepository, "findByIds").mockResolvedValue(
      new Map([
        [
          "msg_src",
          {
            id: "msg_src",
            streamId: "stream_target",
            contentJson: doc(paragraph({ type: "text", text: sourceText })),
          } as any,
        ],
      ])
    )
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])
    const invented = quoteReplyNode("stream_target", "msg_src", "invented wording")
    const pinned = { ...invented, attrs: { ...invented.attrs, version: 1, range: { from: 0, to: 5 } } }
    const versionOnly = { ...invented, attrs: { ...invented.attrs, version: 1 } }

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: [],
      contentJson: doc(
        quoteReplyNode("stream_target", "msg_src", "We ship it Friday"),
        quoteReplyNode("stream_target", "msg_src", "the migration on Friday"),
        pinned,
        versionOnly
      ),
    })

    expect({ dropped: result.dropped, contentJson: result.contentJson }).toEqual({
      dropped: [],
      contentJson: doc(
        quoteReplyNode("stream_target", "msg_src", sourceText),
        quoteReplyNode("stream_target", "msg_src", "the migration on Friday"),
        pinned,
        versionOnly
      ),
    })
  })

  it("drops attachmentReference when the workspace-scoped lookup does not find the attachment", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    const findSpy = spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(attachmentRefNode("att_phantom"), attachmentRefNode("att_other_ws"))),
    })

    expect(findSpy).toHaveBeenCalledWith(expect.anything(), "ws_1", ["att_phantom", "att_other_ws"])
    expect(result.dropped.map((d) => d.reason)).toEqual(["attachment-not-found", "attachment-not-found"])
  })

  it("falls back to reference-projection scope when the attachment's own stream is out of scope", async () => {
    // Attachment lives in stream_source (not in scope), but referenced from
    // stream_visible (in scope). Mirrors AttachmentService.getAccessible —
    // the ref projection lets the agent re-surface what she could already see.
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([
      {
        id: "att_a",
        workspaceId: "ws_1",
        streamId: "stream_source",
        safetyStatus: AttachmentSafetyStatuses.CLEAN,
      } as any,
    ])
    const refSpy = spyOn(AttachmentReferenceRepository, "findReferencingStreamIds").mockResolvedValue([
      "stream_visible",
    ])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_visible", "stream_target"],
      contentJson: doc(paragraph(attachmentRefNode("att_a"))),
    })

    expect(refSpy).toHaveBeenCalled()
    expect(result.dropped).toEqual([])
    expect(JSON.stringify(result.contentJson)).toContain("att_a")
  })

  it("drops attachment when neither direct stream nor any referencing stream is in scope", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([
      {
        id: "att_secret",
        workspaceId: "ws_1",
        streamId: "stream_private",
        safetyStatus: AttachmentSafetyStatuses.CLEAN,
      } as any,
    ])
    spyOn(AttachmentReferenceRepository, "findReferencingStreamIds").mockResolvedValue(["stream_other_private"])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(attachmentRefNode("att_secret"))),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "attachmentReference",
      reason: "attachment-out-of-scope",
      ids: { id: "att_secret" },
    })
  })

  it("drops attachments whose safetyStatus isn't clean — mirrors event-service's malware-scan gate", async () => {
    // Defense in depth: the strip helper must reject malware-scan-quarantined
    // attachments BEFORE event-service throws on them, otherwise they'd
    // survive strip and crash the whole message at write time.
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([
      {
        id: "att_quarantined",
        workspaceId: "ws_1",
        streamId: "stream_target",
        safetyStatus: "quarantined",
      } as any,
    ])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      // Stream IS in scope — only the safety check should fail it.
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(attachmentRefNode("att_quarantined"))),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "attachmentReference",
      reason: "attachment-not-clean",
      ids: { id: "att_quarantined" },
    })
  })

  it("keeps memoEmbed when the memo resolves to an active memo in the workspace", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([["memo_a", { id: "memo_a", status: "active" } as any]])
    )

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      // Deliberately no stream reach for the memo's source — memoEmbed visibility
      // is enforced per-recipient at render time, so scope is not re-checked here.
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(memoEmbedNode("memo_a"))),
    })

    expect(result.dropped).toEqual([])
    expect(JSON.stringify(result.contentJson)).toContain("memo_a")
  })

  it("drops memoEmbed when the memo id resolves to nothing in the workspace", async () => {
    // INV-8: hallucinated ids and cross-workspace memos both collapse into an
    // empty map and surface as "not found".
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(new Map())

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(memoEmbedNode("memo_phantom"))),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "memoEmbed",
      reason: "memo-not-found",
      ids: { memoId: "memo_phantom" },
    })
    expect(JSON.stringify(result.contentJson)).not.toContain("memo_phantom")
    expect(JSON.stringify(result.contentJson)).not.toContain("memoEmbed")
  })

  it("drops memoEmbed when the memo exists but is no longer active", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])
    spyOn(MemoRepository, "findByIdsInWorkspace").mockResolvedValue(
      new Map([["memo_archived", { id: "memo_archived", status: "archived" } as any]])
    )

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(paragraph(memoEmbedNode("memo_archived"))),
    })

    expect(result.dropped).toHaveLength(1)
    expect(result.dropped[0]).toMatchObject({
      type: "memoEmbed",
      reason: "memo-not-active",
      ids: { memoId: "memo_archived" },
    })
  })

  it("should drop docEmbed when the doc is outside the agent's scope, reached only through a grant, or not a doc, and keep it when inside", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    spyOn(StreamRepository, "findByIds").mockResolvedValue([
      { id: "stream_doc_open", type: "doc", rootStreamId: "stream_target" } as any,
      { id: "stream_doc_private", type: "doc", rootStreamId: "stream_private" } as any,
      { id: "stream_doc_granted", type: "doc", rootStreamId: "stream_private" } as any,
      { id: "stream_doc_top_level", type: "doc", rootStreamId: null } as any,
      { id: "stream_target", type: "channel", rootStreamId: null } as any,
    ])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target", "stream_doc_open", "stream_doc_granted", "stream_doc_top_level"],
      contentJson: doc(
        paragraph(
          docEmbedNode("stream_doc_open"),
          docEmbedNode("stream_doc_private"),
          docEmbedNode("stream_doc_granted"),
          docEmbedNode("stream_doc_top_level"),
          docEmbedNode("stream_target")
        )
      ),
    })

    // A top-level doc in scope may be there through a grant alone: the scope cannot tell, so it drops.
    expect(result.dropped).toEqual([
      { type: "docEmbed", reason: "doc-out-of-scope", ids: { docId: "stream_doc_private" } },
      { type: "docEmbed", reason: "doc-out-of-scope", ids: { docId: "stream_doc_granted" } },
      { type: "docEmbed", reason: "doc-out-of-scope", ids: { docId: "stream_doc_top_level" } },
      { type: "docEmbed", reason: "doc-not-found", ids: { docId: "stream_target" } },
    ])
    expect(JSON.stringify(result.contentJson)).toContain("stream_doc_open")
    expect(JSON.stringify(result.contentJson)).not.toContain("stream_doc_private")
  })

  it("re-serializes the cleaned tree to markdown so contentJson and contentMarkdown stay in sync", async () => {
    spyOn(MessageRepository, "findByIds").mockResolvedValue(new Map())
    spyOn(AttachmentRepository, "findByIds").mockResolvedValue([])

    const result = await stripInaccessibleAgentRefs({
      pool,
      workspaceId: "ws_1",
      targetStreamId: "stream_target",
      accessibleStreamIds: ["stream_target"],
      contentJson: doc(
        paragraph({ type: "text", text: "Take a look:" }),
        sharedMessageNode("stream_phantom", "msg_phantom"),
        paragraph({ type: "text", text: "Thoughts?" })
      ),
    })

    expect(result.contentMarkdown).toContain("Take a look:")
    expect(result.contentMarkdown).toContain("Thoughts?")
    expect(result.contentMarkdown).not.toContain("shared-message:")
    expect(result.contentMarkdown).not.toContain("msg_phantom")
  })
})
