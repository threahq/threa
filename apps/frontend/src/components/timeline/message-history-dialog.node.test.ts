import { describe, it, expect } from "vitest"
import { buildRevisionList } from "./message-history-dialog"
import type { MessageVersion } from "@threahq/types"

function createVersion(overrides: Partial<MessageVersion> = {}): MessageVersion {
  return {
    id: "msgv_1",
    messageId: "msg_1",
    versionNumber: 1,
    contentJson: { type: "doc", content: [] },
    contentMarkdown: "version content",
    editedBy: "member_1",
    createdAt: "2026-02-17T10:00:00Z",
    ...overrides,
  }
}

const MESSAGE_CREATED_AT = "2026-02-17T08:00:00Z"

describe("buildRevisionList", () => {
  it("should sort previous versions in descending order (newest first)", () => {
    const versions = [
      createVersion({ versionNumber: 1, contentMarkdown: "first" }),
      createVersion({ id: "msgv_2", versionNumber: 2, contentMarkdown: "second" }),
      createVersion({ id: "msgv_3", versionNumber: 3, contentMarkdown: "third" }),
    ]

    const revisions = buildRevisionList(versions, { contentMarkdown: "current" }, MESSAGE_CREATED_AT)

    expect(revisions.map((r) => r.revisionNumber)).toEqual([4, 3, 2, 1])
    expect(revisions.every((r, i) => r.isCurrent === (i === 0))).toBe(true)
  })

  it("should shift timestamps so each revision shows when its content was introduced", () => {
    const versions = [
      createVersion({ versionNumber: 1, contentMarkdown: "first", createdAt: "2026-02-17T10:00:00Z" }),
      createVersion({ id: "msgv_2", versionNumber: 2, contentMarkdown: "second", createdAt: "2026-02-17T11:00:00Z" }),
    ]

    const revisions = buildRevisionList(
      versions,
      { contentMarkdown: "current", editedAt: "2026-02-17T11:00:00Z" },
      MESSAGE_CREATED_AT
    )

    expect(revisions).toMatchObject([
      { timestamp: "2026-02-17T11:00:00Z" },
      { timestamp: "2026-02-17T10:00:00Z" },
      { timestamp: MESSAGE_CREATED_AT },
    ])
  })
})
