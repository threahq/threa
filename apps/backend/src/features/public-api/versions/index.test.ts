import { describe, expect, test } from "bun:test"
import {
  API_VERSIONS,
  CURRENT_API_VERSION,
  VERSION_CHANGES,
  changesAfter,
  deriveVersionSpec,
  parseApiVersion,
  type OpenApiSpec,
  type VersionChange,
} from "./index"

describe("parseApiVersion", () => {
  test("returns a known version unchanged", () => {
    expect(parseApiVersion(CURRENT_API_VERSION)).toBe(CURRENT_API_VERSION)
  })

  test("throws 400 INVALID_API_VERSION on an unknown version, listing known versions", () => {
    let thrown: unknown
    try {
      parseApiVersion("2020-01-01")
    } catch (err) {
      thrown = err
    }
    expect(thrown).toMatchObject({
      status: 400,
      code: "INVALID_API_VERSION",
      message: expect.stringContaining(API_VERSIONS.join(", ")),
    })
  })
})

const change = (version: string, ops: string[] = []): VersionChange => ({
  version: version as VersionChange["version"],
  description: `change ${version}`,
  operations: new Set(ops as never[]),
})

describe("changesAfter", () => {
  test("returns only strictly-newer changes, in registry order", () => {
    const a = change("2026-08-01")
    const b = change("2026-11-01")
    const c = change("2027-01-01")
    expect(changesAfter("2026-07-12" as never, [a, b, c])).toEqual([a, b, c])
    // Equal is excluded — a caller pinned AT a change's version already has it.
    expect(changesAfter("2026-11-01" as never, [a, b, c])).toEqual([c])
    expect(changesAfter("2027-01-01" as never, [a, b, c])).toEqual([])
  })
})

describe("deriveVersionSpec", () => {
  const canonical = (): OpenApiSpec => ({ openapi: "3.0.3", info: { title: "T", version: "9999-99-99" }, paths: {} })

  const specChange = (version: string, marker: string): VersionChange => ({
    version: version as VersionChange["version"],
    description: `change ${version}`,
    operations: new Set(),
    downgradeSpec: (spec) => ({ ...spec, [`downgraded_${marker}`]: true }),
  })

  test("applies downgradeSpec newest→oldest for changes strictly newer than the target version", () => {
    const older = specChange("2026-08-01", "older")
    const newer = specChange("2026-11-01", "newer")

    // Target older than both → both applied.
    const both = deriveVersionSpec(canonical(), "2026-07-12" as never, [older, newer])
    expect(both).toMatchObject({ downgraded_older: true, downgraded_newer: true, info: { version: "2026-07-12" } })

    // Target at the older change's version → only the newer change applies.
    const onlyNewer = deriveVersionSpec(canonical(), "2026-08-01" as never, [older, newer])
    expect(onlyNewer.downgraded_newer).toBe(true)
    expect(onlyNewer.downgraded_older).toBeUndefined()

    // Target at the newest version → no changes apply.
    const none = deriveVersionSpec(canonical(), "2026-11-01" as never, [older, newer])
    expect(none.downgraded_older).toBeUndefined()
    expect(none.downgraded_newer).toBeUndefined()
  })
})

describe("VERSION_CHANGES: the anchorId stream change (first real entry)", () => {
  const anchorChange = VERSION_CHANGES.find((c) => c.operations.has("listStreams"))!
  const ctx = { operationId: "getStream" } as const

  test("downgradeResponse lowers a message-anchored stream to parentMessageId (single-object envelope)", () => {
    const out = anchorChange.downgradeResponse!({ data: { id: "stream_t", type: "thread", anchorId: "msg_abc" } }, ctx)
    expect(out).toEqual({ data: { id: "stream_t", type: "thread", parentMessageId: "msg_abc" } })
  })

  test("downgradeResponse drops an event anchor entirely — old clients never knew that shape", () => {
    const out = anchorChange.downgradeResponse!(
      { data: { id: "stream_t", type: "thread", anchorId: "event_xyz" } },
      ctx
    )
    expect(out).toEqual({ data: { id: "stream_t", type: "thread" } })
  })
})

describe("VERSION_CHANGES: the 2026-07-24 slots change", () => {
  const slotsChange = VERSION_CHANGES.find((c) => c.version === "2026-07-24")!

  test("downgradeResponse strips only the top-level slots map for a scoped operation", () => {
    const payload = { data: [{ id: "msg_1" }], hasMore: false, slots: { "shared:msg_src": { state: "ok" } } }
    const out = slotsChange.downgradeResponse!(payload, { operationId: "listMessages" })
    expect(out).toEqual({ data: [{ id: "msg_1" }], hasMore: false })
  })

  test("composes newest→oldest: a 2026-07-12 pin gets both the slots strip and the anchor downgrade", () => {
    const spec: OpenApiSpec = {
      paths: {
        "/messages": {
          get: {
            operationId: "listMessages",
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: { type: "object", properties: { slots: { type: "object" } }, required: ["slots"] },
                  },
                },
              },
            },
          },
        },
        "/streams/{id}": {
          get: {
            operationId: "getStream",
            responses: {
              "200": {
                content: {
                  "application/json": {
                    schema: {
                      type: "object",
                      properties: {
                        data: {
                          type: "object",
                          properties: { id: { type: "string" }, anchorId: { type: "string" } },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    }
    const out = deriveVersionSpec(spec, "2026-07-12" as never) as any
    // Slots stripped from listMessages (2026-07-24 change).
    expect(
      out.paths["/messages"].get.responses["200"].content["application/json"].schema.properties.slots
    ).toBeUndefined()
    // anchorId removed from getStream (2026-07-22 change).
    expect(
      out.paths["/streams/{id}"].get.responses["200"].content["application/json"].schema.properties.data.properties
        .anchorId
    ).toBeUndefined()
    expect(out.info.version).toBe("2026-07-12")
  })
})

describe("VERSION_CHANGES: the 2026-08-21 pinned-reference change", () => {
  const pinChange = VERSION_CHANGES.find((c) => c.version === "2026-08-21")!
  const ok = (messageId: string, version: number, range: { from: number; to: number } | null) => ({
    type: "sharedMessage",
    state: "ok",
    messageId,
    content: range ? "span" : `whole v${version}`,
    version,
    currentRevision: 3,
    range,
  })

  test("downgradeResponse collapses reference keys onto one legacy key per source without the pin fields", () => {
    const payload = {
      data: [],
      slots: {
        "shared:msg_a@2:1-4": ok("msg_a", 2, { from: 1, to: 4 }),
        "shared:msg_a@1": ok("msg_a", 1, null),
        "shared:msg_a@3": ok("msg_a", 3, null),
        "shared:msg_b": {
          type: "sharedMessage",
          state: "deleted",
          messageId: "msg_b",
          deletedAt: "2026-08-21T00:00:00.000Z",
        },
      },
    }
    expect(pinChange.downgradeResponse!(payload, { operationId: "listMessages" })).toEqual({
      data: [],
      slots: {
        "shared:msg_a": { type: "sharedMessage", state: "ok", messageId: "msg_a", content: "whole v3" },
        "shared:msg_b": {
          type: "sharedMessage",
          state: "deleted",
          messageId: "msg_b",
          deletedAt: "2026-08-21T00:00:00.000Z",
        },
      },
    })
  })
})

describe("VERSION_CHANGES: the 2026-10-01 unclaimed-user change", () => {
  const unclaimedChange = VERSION_CHANGES.find((c) => c.version === "2026-10-01")!

  test("downgradeResponse drops users without an email and keeps the page metadata", () => {
    const payload = {
      data: [
        { id: "usr_a", name: "A", slug: "a", email: "a@example.com", role: "member" },
        { id: "usr_b", name: "B", slug: "b", role: "member" },
      ],
      hasMore: true,
      cursor: "c1",
    }
    expect(unclaimedChange.downgradeResponse!(payload, { operationId: "listUsers" })).toEqual({
      data: [{ id: "usr_a", name: "A", slug: "a", email: "a@example.com", role: "member" }],
      hasMore: true,
      cursor: "c1",
    })
  })
})

describe("VERSION_CHANGES: the 2026-10-04 guest_public change", () => {
  const guestPublicChange = VERSION_CHANGES.find((c) => c.version === "2026-10-04")!

  test("should report a guest_public source as public and leave every other slot alone", () => {
    const okSlot = { type: "sharedMessage", state: "ok", messageId: "msg_ok", content: "hi" }
    const privateSlot = (sourceVisibility: string) => ({
      type: "sharedMessage",
      state: "private",
      messageId: "msg_p",
      sourceStreamKind: "channel",
      sourceVisibility,
    })
    const payload = {
      data: [{ id: "msg_1" }],
      slots: { "msg_ok@1": okSlot, msg_gp: privateSlot("guest_public"), msg_pr: privateSlot("private") },
    }
    expect(guestPublicChange.downgradeResponse!(payload, { operationId: "listMessages" })).toEqual({
      data: [{ id: "msg_1" }],
      slots: { "msg_ok@1": okSlot, msg_gp: privateSlot("public"), msg_pr: privateSlot("private") },
    })
  })

  test("should report a guest_public stream as public and leave every other stream alone", () => {
    const stream = (id: string, visibility: string) => ({ id, visibility, type: "channel" })
    const page = { data: [stream("stream_gp", "guest_public"), stream("stream_pub", "public")], hasMore: false }
    const single = { data: stream("stream_gp", "guest_public") }

    expect({
      page: guestPublicChange.downgradeResponse!(page, { operationId: "listStreams" }),
      single: guestPublicChange.downgradeResponse!(single, { operationId: "getStream" }),
      updated: guestPublicChange.downgradeResponse!(single, { operationId: "updateStream" }),
      archived: guestPublicChange.downgradeResponse!(single, { operationId: "archiveStream" }),
      unarchived: guestPublicChange.downgradeResponse!(single, { operationId: "unarchiveStream" }),
      private: guestPublicChange.downgradeResponse!(
        { data: stream("stream_pr", "private") },
        { operationId: "updateStream" }
      ),
    }).toEqual({
      page: { data: [stream("stream_gp", "public"), stream("stream_pub", "public")], hasMore: false },
      single: { data: stream("stream_gp", "public") },
      updated: { data: stream("stream_gp", "public") },
      archived: { data: stream("stream_gp", "public") },
      unarchived: { data: stream("stream_gp", "public") },
      private: { data: stream("stream_pr", "private") },
    })
  })
})

describe("VERSION_CHANGES: the 2026-10-29 top-level doc change", () => {
  const topLevelDocChange = VERSION_CHANGES.find((c) => c.version === "2026-10-29")!
  const doc = (id: string, hostStreamId: string | null) => ({ id, hostStreamId, title: null, seq: 0 })

  test("should drop top-level docs from a listDocs page and keep the page metadata", () => {
    const page = { data: [doc("stream_hosted", "stream_host"), doc("stream_top", null)], hasMore: true, cursor: "c1" }

    expect(topLevelDocChange.downgradeResponse!(page, { operationId: "listDocs" })).toEqual({
      data: [doc("stream_hosted", "stream_host")],
      hasMore: true,
      cursor: "c1",
    })
  })
})

describe("VERSION_CHANGES: the 2026-12-06 action item change", () => {
  const actionItemChange = VERSION_CHANGES.find((c) => c.version === "2026-12-06")!
  const memo = (id: string, knowledgeType: string) => ({ id, title: "T", knowledgeType })

  test("should report an action item as context in search, recall and get, and leave other memos alone", () => {
    const searchPage = {
      data: [
        { memo: memo("memo_a", "action_item"), distance: 0.1 },
        { memo: memo("memo_d", "decision"), distance: 0.2 },
      ],
    }
    const recall = { data: [memo("memo_a", "action_item"), memo("memo_l", "learning")], outcome: "relevant" }
    const detail = { data: { memo: memo("memo_a", "action_item"), distance: 0, sourceMessages: [] } }

    expect({
      search: actionItemChange.downgradeResponse!(searchPage, { operationId: "searchMemos" }),
      recall: actionItemChange.downgradeResponse!(recall, { operationId: "recallMemos" }),
      detail: actionItemChange.downgradeResponse!(detail, { operationId: "getMemo" }),
    }).toEqual({
      search: {
        data: [
          { memo: memo("memo_a", "context"), distance: 0.1 },
          { memo: memo("memo_d", "decision"), distance: 0.2 },
        ],
      },
      recall: { data: [memo("memo_a", "context"), memo("memo_l", "learning")], outcome: "relevant" },
      detail: { data: { memo: memo("memo_a", "context"), distance: 0, sourceMessages: [] } },
    })
  })

  test("should widen an older pin's context filter to the action items it sees as context", () => {
    expect({
      context: actionItemChange.upgradeRequest!(
        { query: "q", knowledgeType: ["decision", "context"] },
        { operationId: "searchMemos" }
      ),
      noContext: actionItemChange.upgradeRequest!(
        { query: "q", knowledgeType: ["decision"] },
        { operationId: "searchMemos" }
      ),
      unfiltered: actionItemChange.upgradeRequest!({ query: "q" }, { operationId: "searchMemos" }),
    }).toEqual({
      context: { query: "q", knowledgeType: ["decision", "context", "action_item"] },
      noContext: { query: "q", knowledgeType: ["decision"] },
      unfiltered: { query: "q" },
    })
  })

  test("should hide owner and due date from older pins in search, recall and get, whatever the knowledge type", () => {
    const owned = (id: string, knowledgeType: string) => ({
      ...memo(id, knowledgeType),
      ownerUserId: knowledgeType === "action_item" ? "usr_ada" : null,
      dueAt: knowledgeType === "action_item" ? "2026-03-13T22:59:59.000Z" : null,
    })
    const searchPage = { data: [{ memo: owned("memo_a", "action_item"), distance: 0.1 }] }
    const recall = { data: [owned("memo_a", "action_item"), owned("memo_l", "learning")], outcome: "relevant" }
    const detail = { data: { memo: owned("memo_l", "learning"), distance: 0, sourceMessages: [] } }

    expect({
      search: actionItemChange.downgradeResponse!(searchPage, { operationId: "searchMemos" }),
      recall: actionItemChange.downgradeResponse!(recall, { operationId: "recallMemos" }),
      detail: actionItemChange.downgradeResponse!(detail, { operationId: "getMemo" }),
    }).toEqual({
      search: { data: [{ memo: memo("memo_a", "context"), distance: 0.1 }] },
      recall: { data: [memo("memo_a", "context"), memo("memo_l", "learning")], outcome: "relevant" },
      detail: { data: { memo: memo("memo_l", "learning"), distance: 0, sourceMessages: [] } },
    })
  })
})
