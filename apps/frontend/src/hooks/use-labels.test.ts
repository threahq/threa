import { beforeEach, describe, expect, it } from "vitest"
import { LabelableResourceTypes, type Label, type LabelAssignment } from "@threahq/types"
import { db } from "@/db"
import { reconcileLabels, selectLabelStreams, selectLabeledStreamIds, type CachedLabelAssignment } from "./use-labels"
import type { CachedStream } from "@/db"

const WORKSPACE_ID = "ws_test"

function makeLabel(overrides: Partial<Label> & { id: string }): Label {
  const now = new Date().toISOString()
  return {
    workspaceId: WORKSPACE_ID,
    creatorActorType: "user",
    creatorUserId: "user_me",
    name: "Sample",
    slug: "sample",
    color: "#3A91C7",
    emoji: null,
    description: null,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    ...overrides,
  }
}

function makeAssignment(
  overrides: Partial<LabelAssignment> & { labelId: string; resourceId: string }
): LabelAssignment {
  return {
    workspaceId: WORKSPACE_ID,
    resourceType: "stream",
    actorType: "user",
    userId: "user_me",
    assignedAt: new Date().toISOString(),
    ...overrides,
  }
}

describe("reconcileLabels", () => {
  beforeEach(async () => {
    await db.labels.clear()
    await db.labelAssignments.clear()
  })

  it("deletes cached labels missing from the server response", async () => {
    await db.labels.put({
      ...makeLabel({ id: "lbl_stale", name: "Stale" }),
      _cachedAt: Date.now() - 60_000,
    })

    await reconcileLabels(WORKSPACE_ID, [makeLabel({ id: "lbl_kept", name: "Kept" })], [])

    const labels = await db.labels.where("workspaceId").equals(WORKSPACE_ID).toArray()
    expect(labels.map((l) => l.id)).toEqual(["lbl_kept"])
  })

  it("preserves a row written after the fetch started (socket race)", async () => {
    const fetchStartedAt = Date.now()
    // A `label:*` socket handler wrote this row while the HTTP snapshot was in
    // flight, so the snapshot can't know about it — its _cachedAt is newer than
    // the fetch start and it must survive the prune.
    await db.labels.put({ ...makeLabel({ id: "lbl_socket", name: "Socket" }), _cachedAt: fetchStartedAt + 5_000 })

    await reconcileLabels(WORKSPACE_ID, [makeLabel({ id: "lbl_snapshot" })], [], fetchStartedAt)

    const labels = await db.labels.where("workspaceId").equals(WORKSPACE_ID).toArray()
    expect(labels.map((l) => l.id).sort()).toEqual(["lbl_snapshot", "lbl_socket"])
  })

  it("only touches the targeted workspace", async () => {
    // Seed an unrelated workspace's row — it should survive reconciliation
    // for WORKSPACE_ID.
    await db.labels.put({
      ...makeLabel({ id: "lbl_other_ws", workspaceId: "ws_other" }),
      _cachedAt: Date.now(),
    })

    await reconcileLabels(WORKSPACE_ID, [makeLabel({ id: "lbl_local" })], [])

    const other = await db.labels.where("workspaceId").equals("ws_other").toArray()
    expect(other.map((l) => l.id)).toEqual(["lbl_other_ws"])
  })

  it("upserts assignments and prunes ones missing from the server response", async () => {
    // A stale assignment cached from before — the server no longer reports it.
    await db.labelAssignments.put({
      id: `${WORKSPACE_ID}:stream:strm_stale:lbl_1:user_me`,
      workspaceId: WORKSPACE_ID,
      labelId: "lbl_1",
      resourceType: "stream",
      resourceId: "strm_stale",
      userId: "user_me",
      assignedAt: new Date().toISOString(),
      _cachedAt: Date.now() - 60_000,
    })

    await reconcileLabels(
      WORKSPACE_ID,
      [makeLabel({ id: "lbl_1" })],
      [makeAssignment({ labelId: "lbl_1", resourceId: "strm_live" })]
    )

    const assignments = await db.labelAssignments.where("workspaceId").equals(WORKSPACE_ID).toArray()
    expect(assignments.map((a) => a.resourceId)).toEqual(["strm_live"])
    expect(assignments[0].id).toBe(`${WORKSPACE_ID}:stream:strm_live:lbl_1:user_me`)
  })
})

function cachedAssignment(
  labelId: string,
  resourceId: string,
  overrides: Partial<CachedLabelAssignment> = {}
): CachedLabelAssignment {
  return {
    id: `${WORKSPACE_ID}:${LabelableResourceTypes.STREAM}:${resourceId}:${labelId}:user_me`,
    workspaceId: WORKSPACE_ID,
    labelId,
    resourceType: LabelableResourceTypes.STREAM,
    resourceId,
    userId: "user_me",
    assignedAt: "2026-01-01T00:00:00.000Z",
    _cachedAt: 0,
    ...overrides,
  }
}

function cachedStream(id: string, overrides: Partial<CachedStream> = {}): CachedStream {
  return {
    id,
    workspaceId: WORKSPACE_ID,
    type: "scratchpad",
    displayName: id,
    slug: null,
    description: null,
    visibility: "private",
    parentStreamId: null,
    parentMessageId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_me",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
    lastMessagePreview: null,
    _cachedAt: 0,
    ...overrides,
  }
}

describe("selectLabelStreams", () => {
  it("returns the streams carrying the label, newest activity first", () => {
    const assignments = [cachedAssignment("label_a", "stream_old"), cachedAssignment("label_a", "stream_new")]
    const streams = [
      cachedStream("stream_old", {
        lastMessagePreview: {
          authorId: "user_me",
          authorType: "user",
          content: "x",
          createdAt: "2026-01-02T00:00:00.000Z",
        },
      }),
      cachedStream("stream_new", {
        lastMessagePreview: {
          authorId: "user_me",
          authorType: "user",
          content: "y",
          createdAt: "2026-03-01T00:00:00.000Z",
        },
      }),
    ]

    expect(selectLabelStreams(assignments, streams, "label_a").map((s) => s.id)).toEqual(["stream_new", "stream_old"])
  })

  it("never lists an aside under a label (asides are reachable by anchor row only)", () => {
    const assignments = [cachedAssignment("label_a", "stream_keep"), cachedAssignment("label_a", "stream_aside")]
    const streams = [cachedStream("stream_keep"), cachedStream("stream_aside", { type: "aside" })]

    expect(selectLabelStreams(assignments, streams, "label_a").map((s) => s.id)).toEqual(["stream_keep"])
  })

  it("should list a labeled hosted doc on the label page when docs are hidden from the sidebar", () => {
    const assignments = [cachedAssignment("label_a", "stream_doc")]
    const streams = [
      cachedStream("stream_host"),
      cachedStream("stream_doc", { type: "doc", parentStreamId: "stream_host" }),
    ]

    expect(selectLabelStreams(assignments, streams, "label_a").map((s) => s.id)).toEqual(["stream_doc"])
  })
})

describe("selectLabeledStreamIds", () => {
  it("returns null when no labels are selected — no filter, not an empty match", () => {
    expect(selectLabeledStreamIds([cachedAssignment("label_a", "stream_1")], [])).toBeNull()
  })
})
