import { describe, test, expect, beforeAll, afterAll } from "bun:test"
import { Pool } from "pg"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { setupTestDatabase } from "./setup"
import { SyncLogRepository, type SyncLogEntryInput } from "../../src/features/sync"
import { permissionGroup } from "../../src/lib/outbox"

const MEMBERS_WRITE_GROUP = permissionGroup(WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE)

describe("SyncLogRepository catch-up reads", () => {
  let pool: Pool

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function reserveOutboxIds(count: number): Promise<bigint[]> {
    const result = await pool.query<{ id: string }>(
      `SELECT nextval('outbox_id_seq') AS id FROM generate_series(1, $1)`,
      [count]
    )
    return result.rows.map((r) => BigInt(r.id))
  }

  function uniqueId(prefix: string): string {
    return `${prefix}_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`
  }

  async function addMembership(workspaceId: string, streamId: string, userId: string): Promise<void> {
    await pool.query(
      `INSERT INTO stream_members (workspace_id, stream_id, member_id) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, stream_id, member_id) DO NOTHING`,
      [workspaceId, streamId, userId]
    )
  }

  /** Inserts a thread stream whose visibility inherits from `rootStreamId`. */
  async function addThread(workspaceId: string, threadId: string, rootStreamId: string, parentStreamId: string) {
    await pool.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, parent_stream_id, root_stream_id, created_by)
       VALUES ($1, $2, 'thread', 'private', $3, $4, $5)`,
      [threadId, workspaceId, parentStreamId, rootStreamId, uniqueId("usr")]
    )
  }

  /** Inserts a top-level (root) channel stream with the given visibility. */
  async function addRootStream(workspaceId: string, streamId: string, visibility: "public" | "private") {
    await pool.query(
      `INSERT INTO streams (id, workspace_id, type, visibility, root_stream_id, created_by)
       VALUES ($1, $2, 'channel', $3, NULL, $4)`,
      [streamId, workspaceId, visibility, uniqueId("usr")]
    )
  }

  /** Appends one entry and returns its sync id. */
  async function appendEntry(workspaceId: string, entry: Omit<SyncLogEntryInput, "outboxEventId">): Promise<bigint> {
    const [outboxEventId] = await reserveOutboxIds(1)
    const assigned = await SyncLogRepository.appendForWorkspace(pool, workspaceId, [{ ...entry, outboxEventId }])
    return assigned.get(outboxEventId)!.syncId
  }

  function listFor(workspaceId: string, userId: string, after = 0n, limit = 100, permissionGroups: string[] = []) {
    return SyncLogRepository.listEntriesForUser(pool, { workspaceId, userId, permissionGroups, after, limit })
  }

  test("filters entries to the requester's groups: workspace, own user, member streams", async () => {
    const workspaceId = uniqueId("ws")
    const alice = uniqueId("usr")
    const bob = uniqueId("usr")
    const aliceStream = uniqueId("stream")
    const bobStream = uniqueId("stream")
    await addMembership(workspaceId, aliceStream, alice)
    await addMembership(workspaceId, bobStream, bob)

    const workspaceWide = await appendEntry(workspaceId, {
      eventType: "stream:created",
      groups: ["workspace"],
      payload: { workspaceId, kind: "workspace-wide" },
    })
    const aliceOnly = await appendEntry(workspaceId, {
      eventType: "activity:created",
      groups: [`user:${alice}`],
      payload: { workspaceId, kind: "alice-only" },
    })
    const aliceStreamEntry = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${aliceStream}`],
      payload: { workspaceId, kind: "alice-stream" },
    })
    const bobStreamEntry = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${bobStream}`],
      payload: { workspaceId, kind: "bob-stream" },
    })

    const aliceEntries = await listFor(workspaceId, alice)
    expect(aliceEntries.map((e) => e.syncId)).toEqual([workspaceWide, aliceOnly, aliceStreamEntry])

    const bobEntries = await listFor(workspaceId, bob)
    expect(bobEntries.map((e) => e.syncId)).toEqual([workspaceWide, bobStreamEntry])
  })

  test("admits permission-group entries only for holders of the permission", async () => {
    const workspaceId = uniqueId("ws")
    const admin = uniqueId("usr")
    const member = uniqueId("usr")

    const invite = await appendEntry(workspaceId, {
      eventType: "invitation:sent",
      groups: [MEMBERS_WRITE_GROUP],
      payload: { workspaceId, invitationId: uniqueId("inv"), email: "invitee@example.com" },
    })

    // The admin holds members:write (passes its permission group); the member
    // does not, so the invitation entry never reaches them.
    const adminEntries = await listFor(workspaceId, admin, 0n, 100, [MEMBERS_WRITE_GROUP])
    expect(adminEntries.map((e) => e.syncId)).toEqual([invite])

    const memberEntries = await listFor(workspaceId, member, 0n, 100, [])
    expect(memberEntries.map((e) => e.syncId)).toEqual([])
  })

  test("bounds stream groups by the member_added join position — no pre-join history", async () => {
    const workspaceId = uniqueId("ws")
    const joiner = uniqueId("usr")
    const streamId = uniqueId("stream")

    // Pre-join history: appended before the join, must never surface.
    await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${streamId}`],
      payload: { workspaceId, kind: "pre-join" },
    })
    const joinEntry = await appendEntry(workspaceId, {
      eventType: "stream:member_added",
      groups: [`stream:${streamId}`, `user:${joiner}`],
      payload: { workspaceId, streamId, memberId: joiner },
    })
    await addMembership(workspaceId, streamId, joiner)
    const postJoin = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${streamId}`],
      payload: { workspaceId, kind: "post-join" },
    })

    const entries = await listFor(workspaceId, joiner)
    // Exactly the join entry (via the user group) and post-join content —
    // the exact-array compare proves the pre-join entry stays hidden
    // (windowed snapshots cover that history instead).
    expect(entries.map((e) => e.syncId)).toEqual([joinEntry, postJoin])
  })

  // INV-62: threads inherit access from their root stream; a membership-only
  // filter would silently drop thread content for root-stream members.
  test("thread entries are visible to root-stream members who never joined the thread", async () => {
    const workspaceId = uniqueId("ws")
    const me = uniqueId("usr")
    const outsider = uniqueId("usr")
    const channel = uniqueId("stream")
    const thread = uniqueId("stream")
    await addRootStream(workspaceId, channel, "private")
    await addMembership(workspaceId, channel, me)
    await addThread(workspaceId, thread, channel, channel)

    const threadMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${thread}`],
      payload: { workspaceId, kind: "pierres-thread-reply" },
    })

    // Member of the root channel: sees the thread's content without being a
    // thread member (access inherits from the root, mirroring checkStreamAccess).
    const mine = await listFor(workspaceId, me)
    expect(mine.map((e) => e.syncId)).toEqual([threadMessage])

    // Not a member of the root: sees nothing.
    expect(await listFor(workspaceId, outsider)).toEqual([])
  })

  // INV-62: a public root channel grants read access to every workspace member
  // without a `stream_members` row, so catch-up must replay its events (and its
  // threads') for non-members — the recurring footgun a membership-only filter
  // hits. This mirrors streamAccessPredicateSql's public-root leg.
  test("public channel events reach a non-member; private channel events do not", async () => {
    const workspaceId = uniqueId("ws")
    const outsider = uniqueId("usr")
    const publicChannel = uniqueId("stream")
    const privateChannel = uniqueId("stream")
    const publicThread = uniqueId("stream")
    await addRootStream(workspaceId, publicChannel, "public")
    await addRootStream(workspaceId, privateChannel, "private")
    await addThread(workspaceId, publicThread, publicChannel, publicChannel)

    const publicMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${publicChannel}`],
      payload: { workspaceId, kind: "public-channel" },
    })
    const publicThreadMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${publicThread}`],
      payload: { workspaceId, kind: "public-thread" },
    })
    // Private channel content must stay hidden from a non-member even though a
    // `streams` row exists — the public leg must not over-match private roots.
    await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${privateChannel}`],
      payload: { workspaceId, kind: "private-channel" },
    })

    // The outsider joined nothing yet sees the public channel and its thread
    // (full history, no join bound), but never the private channel.
    const entries = await listFor(workspaceId, outsider)
    expect(entries.map((e) => e.syncId)).toEqual([publicMessage, publicThreadMessage])
  })

  test("a depth-2 thread inherits visibility from the root, not the immediate parent", async () => {
    const workspaceId = uniqueId("ws")
    const me = uniqueId("usr")
    const channel = uniqueId("stream")
    const thread = uniqueId("stream")
    const subThread = uniqueId("stream")
    await addRootStream(workspaceId, channel, "private")
    await addMembership(workspaceId, channel, me)
    await addThread(workspaceId, thread, channel, channel)
    await addThread(workspaceId, subThread, channel, thread)

    const deepMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${subThread}`],
      payload: { workspaceId, kind: "thread-of-thread" },
    })

    expect((await listFor(workspaceId, me)).map((e) => e.syncId)).toEqual([deepMessage])
  })

  test("a thread whose root stream row is missing is denied; adding the root restores inheritance", async () => {
    const workspaceId = uniqueId("ws")
    const me = uniqueId("usr")
    const root = uniqueId("stream") // deliberately left out of `streams` at first
    const thread = uniqueId("stream")
    await addThread(workspaceId, thread, root, root)
    await addMembership(workspaceId, root, me) // member of the still-missing root

    const threadMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${thread}`],
      payload: { workspaceId, kind: "dangling-root-thread" },
    })

    // Root row absent → no inherited access, and the direct-membership leg only
    // covers the root id (which carries no entries of its own), never the thread.
    expect(await listFor(workspaceId, me)).toEqual([])

    // The sole change: the root `streams` row now exists. Inheritance resolves
    // through it (private root + membership) and the thread message is delivered.
    await addRootStream(workspaceId, root, "private")
    expect((await listFor(workspaceId, me)).map((e) => e.syncId)).toEqual([threadMessage])
  })

  test("inherited thread visibility is bounded by the root membership's join position", async () => {
    const workspaceId = uniqueId("ws")
    const joiner = uniqueId("usr")
    const channel = uniqueId("stream")
    const thread = uniqueId("stream")
    await addRootStream(workspaceId, channel, "private")
    await addThread(workspaceId, thread, channel, channel)

    // Thread content from before the channel join, must never surface.
    await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${thread}`],
      payload: { workspaceId, kind: "thread-pre-join" },
    })
    const joinEntry = await appendEntry(workspaceId, {
      eventType: "stream:member_added",
      groups: [`stream:${channel}`, `user:${joiner}`],
      payload: { workspaceId, streamId: channel, memberId: joiner },
    })
    await addMembership(workspaceId, channel, joiner)
    const postJoinThreadMessage = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${thread}`],
      payload: { workspaceId, kind: "thread-post-join" },
    })

    const syncIds = (await listFor(workspaceId, joiner)).map((e) => e.syncId)
    expect(syncIds).toEqual([joinEntry, postJoinThreadMessage])
  })

  test("a rejoin moves the bound forward — entries from the left period stay hidden", async () => {
    const workspaceId = uniqueId("ws")
    const userId = uniqueId("usr")
    const streamId = uniqueId("stream")

    const firstJoin = await appendEntry(workspaceId, {
      eventType: "stream:member_added",
      groups: [`stream:${streamId}`, `user:${userId}`],
      payload: { workspaceId, streamId, memberId: userId },
    })
    // Posted while the user was gone — hidden behind the rejoin bound.
    await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${streamId}`],
      payload: { workspaceId, kind: "while-gone" },
    })
    const rejoin = await appendEntry(workspaceId, {
      eventType: "stream:member_added",
      groups: [`stream:${streamId}`, `user:${userId}`],
      payload: { workspaceId, streamId, memberId: userId },
    })
    await addMembership(workspaceId, streamId, userId)
    const afterRejoin = await appendEntry(workspaceId, {
      eventType: "message:created",
      groups: [`stream:${streamId}`],
      payload: { workspaceId, kind: "after-rejoin" },
    })

    // Both member_added entries reach the user via their user group (which
    // the join bound never gates); the while-gone stream entry stays hidden.
    const syncIds = (await listFor(workspaceId, userId)).map((e) => e.syncId)
    expect(syncIds).toEqual([firstJoin, rejoin, afterRejoin])
  })

  // The prune window is global (its LIMIT spans all workspaces), so expired rows
  // accumulated in a long-lived local threa_test DB crowd a fresh workspace out
  // of the batch and the exact-assertion tests below see an empty prune result.
})
