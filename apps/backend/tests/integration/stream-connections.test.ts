import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  StreamConnectionErrorCodes,
  StreamErrorCodes,
  StreamReadOnlyReasons,
  StreamTypes,
  type StreamConnectionSnapshot,
  type StreamType,
  type Visibility,
} from "@threahq/types"
import { streamConnectionId } from "@threahq/backend-common"
import { setupTestDatabase, addTestMember, withTransaction } from "./setup"
import { ActorCopyRepository, UserRepository, WorkspaceRepository } from "../../src/features/workspaces"
import { WorkspaceUserPermissionsRepository } from "../../src/features/workspace-authz"
import { assertStreamWritable, StreamMemberRepository, StreamRepository } from "../../src/features/streams"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { FeatureFlagOverrideRepository, FeatureFlagService } from "../../src/features/feature-flags"
import { StreamConnectionService } from "../../src/features/stream-connections"
import { StreamConnectionRepository } from "../../src/features/stream-connections/repository"
import { ControlPlaneClient } from "../../src/lib/control-plane-client"
import type { StreamConnectionUpdatedOutboxPayload } from "../../src/lib/outbox"
import { attachmentId, extractionId, messageId, streamId, userId, workspaceId } from "../../src/lib/id"
import { AttachmentExtractionRepository, AttachmentRepository } from "../../src/features/attachments"

interface CpRequest {
  path: string
  body: unknown
}

/** Answers each control-plane call with the next queued response and records what it was sent. */
function startStubControlPlane() {
  const requests: CpRequest[] = []
  const responses: Array<{ status: number; body: unknown }> = []
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url)
      requests.push({ path: url.pathname + url.search, body: req.method === "GET" ? null : await req.json() })
      const next = responses.shift()
      if (!next) return Response.json({ error: "No stub response queued" }, { status: 500 })
      return Response.json(next.body, { status: next.status })
    },
  })
  return {
    url: `http://localhost:${server.port}`,
    requests,
    respond(status: number, body: unknown) {
      responses.push({ status, body })
    },
    reset() {
      requests.length = 0
      responses.length = 0
    },
    stop: () => server.stop(true),
  }
}

describe("StreamConnectionService", () => {
  let pool: Pool
  let cp: ReturnType<typeof startStubControlPlane>
  let service: StreamConnectionService

  async function seedWorkspace(name: string, flag: "on" | "off" = "on") {
    const id = workspaceId()
    await WorkspaceRepository.insert(pool, { id, name, slug: `strconn-${id}`, createdBy: userId() })
    const admin = await addTestMember(pool, id, `admin-${id}`, "admin")
    await FeatureFlagOverrideRepository.replaceForSubject(pool, id, "workspace", id, { streamConnections: flag })
    return { id, name, adminId: admin.id }
  }

  async function seedStream(
    wsId: string,
    createdBy: string,
    type: StreamType = StreamTypes.CHANNEL,
    visibility: Visibility = "public"
  ) {
    const id = streamId()
    return StreamRepository.insert(pool, {
      id,
      workspaceId: wsId,
      type,
      slug: `launch-${id.slice(-6).toLowerCase()}`,
      displayName: "Launch",
      visibility,
      createdBy,
    })
  }

  async function connectionEvents(workspaceIds: string[]) {
    const result = await pool.query<{ payload: StreamConnectionUpdatedOutboxPayload }>(
      `SELECT payload FROM outbox
       WHERE event_type = 'stream_connection:updated' AND payload->>'workspaceId' = ANY($1)
       ORDER BY id`,
      [workspaceIds]
    )
    return result.rows.map((row) => row.payload)
  }

  function snapshot(
    host: { id: string; name: string },
    hostStreamId: string,
    overrides: Partial<StreamConnectionSnapshot> = {}
  ): StreamConnectionSnapshot {
    return {
      id: streamConnectionId(),
      revision: 1,
      state: "invited",
      hostWorkspaceId: host.id,
      hostWorkspaceName: host.name,
      hostRegion: "eu",
      hostStreamId,
      invitedBy: "usr_inviter",
      partnerWorkspaceId: null,
      partnerWorkspaceName: null,
      partnerRegion: null,
      partnerVisibility: null,
      acceptedBy: null,
      peerWorkspaceIds: [],
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      hostWorkspaceIconKey: null,
      partnerWorkspaceIconKey: null,
      ...overrides,
    }
  }

  function activated(
    invited: StreamConnectionSnapshot,
    partner: { id: string; name: string },
    peerWorkspaceIds: string[] = []
  ): StreamConnectionSnapshot {
    return {
      ...invited,
      revision: invited.revision + 1,
      state: "active",
      partnerWorkspaceId: partner.id,
      partnerWorkspaceName: partner.name,
      partnerRegion: "eu",
      partnerVisibility: "private",
      acceptedBy: "usr_accepter",
      peerWorkspaceIds,
    }
  }

  /** A row as one workspace sees it. Only the host's row names the inviter, and only the partner's the accepter and its visibility. */
  function seenBy(
    connection: StreamConnectionSnapshot,
    role: "host" | "partner" | "peer",
    remote: { id: string; name: string; iconKey?: string | null } | null
  ) {
    return {
      id: connection.id,
      role,
      state: connection.state,
      revision: connection.revision,
      streamId: connection.hostStreamId,
      remoteWorkspaceId: remote?.id ?? null,
      remoteWorkspaceName: remote?.name ?? null,
      remoteWorkspaceIconKey: remote?.iconKey ?? null,
      partnerVisibility: role === "partner" ? connection.partnerVisibility : null,
      invitedBy: role === "host" ? connection.invitedBy : null,
      acceptedBy: role === "partner" ? connection.acceptedBy : null,
      expiresAt: connection.expiresAt,
    }
  }

  function listRequest(workspaceId: string, streamId: string, includeIds: string[]) {
    return { path: "/internal/stream-connections/list", body: { workspaceId, streamId, includeIds } }
  }

  beforeAll(async () => {
    pool = await setupTestDatabase()
    cp = startStubControlPlane()
    service = new StreamConnectionService({
      pool,
      controlPlaneClient: new ControlPlaneClient(cp.url, "test-key"),
      featureFlagService: new FeatureFlagService(pool),
    })
  })

  beforeEach(() => cp.reset())

  afterAll(async () => {
    cp.stop()
    await pool.end()
  })

  test("should project a new link on the host and list it for the channel", async () => {
    const host = await seedWorkspace("Acme")
    const stream = await seedStream(host.id, host.adminId)
    const invited = snapshot(host, stream.id)
    cp.respond(201, { snapshot: invited, token: "tok_secret" })
    cp.respond(200, { snapshots: [invited] })

    const result = await service.createInvite({ workspaceId: host.id, streamId: stream.id, userId: host.adminId })
    const minted = [...cp.requests]
    const listed = await service.listForStream({ workspaceId: host.id, streamId: stream.id, userId: host.adminId })

    const connection = seenBy(invited, "host", null)
    // The channel is re-read from the control plane on every list, in case a sync never arrived.
    expect({ result, minted, listed, repaired: cp.requests.slice(minted.length) }).toEqual({
      result: { connection, token: "tok_secret" },
      minted: [
        {
          path: "/internal/stream-connections",
          body: {
            hostWorkspaceId: host.id,
            hostStreamId: stream.id,
            invitedBy: host.adminId,
          },
        },
      ],
      listed: [connection],
      repaired: [listRequest(host.id, stream.id, [invited.id])],
    })
  })

  test("should heal an accept the control plane never delivered when the host lists a pending link", async () => {
    const host = await seedWorkspace("Acme")
    const stream = await seedStream(host.id, host.adminId)
    const invited = snapshot(host, stream.id)
    await service.applySnapshot(invited)
    const remotePartner = { id: workspaceId(), name: "Globex" }
    const accepted = { ...activated(invited, remotePartner), partnerRegion: "us" }
    cp.respond(200, { snapshots: [accepted] })

    const listed = await service.listForStream({ workspaceId: host.id, streamId: stream.id, userId: host.adminId })

    const event = (connection: StreamConnectionSnapshot, remote: { id: string; name: string } | null) => ({
      workspaceId: host.id,
      streamId: stream.id,
      streamVisibility: "public",
      adminMemberUserIds: [],
      connection: seenBy(connection, "host", remote),
    })
    expect({ listed, sent: cp.requests, events: await connectionEvents([host.id]) }).toEqual({
      listed: [seenBy(accepted, "host", remotePartner)],
      sent: [listRequest(host.id, stream.id, [invited.id])],
      events: [event(invited, null), event(accepted, remotePartner)],
    })
  })

  test("should project both sides when host and partner live in this region", async () => {
    const host = await seedWorkspace("Acme")
    const partner = await seedWorkspace("Globex")
    const stream = await seedStream(host.id, host.adminId)
    const invited = snapshot(host, stream.id)
    await service.applySnapshot(invited)
    const active = activated(invited, partner)
    cp.respond(200, { snapshot: active })

    const accepted = await service.accept({
      workspaceId: partner.id,
      userId: partner.adminId,
      token: "tok_secret",
      visibility: "private",
    })

    const partnerView = seenBy(active, "partner", host)
    expect({
      accepted,
      sent: cp.requests,
      host: await StreamConnectionRepository.listLiveForStream(pool, host.id, stream.id),
      partner: await StreamConnectionRepository.listLiveForStream(pool, partner.id, stream.id),
    }).toEqual({
      accepted: partnerView,
      sent: [
        {
          path: "/internal/stream-connections/accept",
          body: {
            token: "tok_secret",
            partnerWorkspaceId: partner.id,
            visibility: "private",
            acceptedBy: partner.adminId,
          },
        },
      ],
      host: [seenBy(active, "host", partner)],
      partner: [partnerView],
    })
  })

  test("should list the workspaces a channel is actively shared with by name, leaving out peer partners, when asked for the host's channel, a thread in it, or the partner's copy", async () => {
    const host = await seedWorkspace("Acme")
    const second = await seedWorkspace("Globex")
    const third = await seedWorkspace("Initech")
    const channel = await seedStream(host.id, host.adminId)
    const thread = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: host.id,
      type: StreamTypes.THREAD,
      parentStreamId: channel.id,
      parentAnchorId: "msg_anchor",
      rootStreamId: channel.id,
      createdBy: host.adminId,
    })
    const copy = await StreamRepository.insert(pool, {
      id: channel.id,
      workspaceId: second.id,
      type: StreamTypes.CHANNEL,
      slug: channel.slug!,
      displayName: "Launch",
      visibility: "private",
      createdBy: second.adminId,
    })
    const icons = {
      host: `avatars/${host.id}/workspace/1700000000001`,
      second: `avatars/${second.id}/workspace/1700000000002`,
    }
    await StreamConnectionRepository.applySnapshots(pool, [
      {
        ...activated(snapshot(host, channel.id, { hostWorkspaceIconKey: icons.host }), second),
        partnerWorkspaceIconKey: icons.second,
        peerWorkspaceIds: [third.id],
      },
      {
        ...activated(snapshot(host, channel.id, { hostWorkspaceIconKey: icons.host }), third),
        peerWorkspaceIds: [second.id],
      },
    ])

    const partners = [
      { id: second.id, name: "Globex", iconKey: icons.second },
      { id: third.id, name: "Initech", iconKey: null },
    ].toSorted((a, b) => a.id.localeCompare(b.id))
    expect({
      channel: await service.listConnectedWorkspaces({ workspaceId: host.id, stream: channel }),
      thread: await service.listConnectedWorkspaces({ workspaceId: host.id, stream: thread }),
      copy: await service.listConnectedWorkspaces({ workspaceId: second.id, stream: copy }),
    }).toEqual({
      channel: partners,
      thread: partners,
      copy: [{ id: host.id, name: "Acme", iconKey: icons.host }],
    })
  })

  test("should refuse a revoke from the partner's side, and any action from an admin who can't see the channel", async () => {
    const host = await seedWorkspace("Acme")
    const partner = await seedWorkspace("Globex")
    const outsider = await addTestMember(pool, host.id, `admin2-${host.id}`, "admin")
    const stream = await seedStream(host.id, host.adminId, StreamTypes.CHANNEL, "private")
    await StreamMemberRepository.insert(pool, host.id, stream.id, host.adminId)
    const pending = snapshot(host, stream.id)
    const joined = activated(snapshot(host, stream.id), partner)
    for (const s of [pending, joined]) await service.applySnapshot(s)

    const outcomes = await Promise.allSettled([
      service.revokeInvite({ workspaceId: partner.id, connectionId: joined.id, userId: partner.adminId }),
      service.revokeInvite({ workspaceId: host.id, connectionId: pending.id, userId: outsider.id }),
      service.createInvite({ workspaceId: host.id, streamId: stream.id, userId: outsider.id }),
      service.listForStream({ workspaceId: host.id, streamId: stream.id, userId: outsider.id }),
    ])

    expect({
      refusals: outcomes.map((o) => (o.status === "rejected" ? (o.reason as { status: number; code: string }) : o)),
      sent: cp.requests,
    }).toEqual({
      refusals: [
        expect.objectContaining({ status: 404, code: StreamConnectionErrorCodes.NOT_FOUND }),
        ...Array(3).fill(expect.objectContaining({ status: 404, code: "STREAM_NOT_FOUND" })),
      ],
      sent: [],
    })
  })

  test("should refuse to share a DM, a thread, an archived channel, an encrypted channel, or another workspace's copy", async () => {
    const host = await seedWorkspace("Acme")
    const dm = await seedStream(host.id, host.adminId, StreamTypes.DM)
    const channel = await seedStream(host.id, host.adminId)
    const thread = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: host.id,
      type: StreamTypes.THREAD,
      parentStreamId: channel.id,
      rootStreamId: channel.id,
      createdBy: host.adminId,
    })
    const archived = await seedStream(host.id, host.adminId)
    await pool.query("UPDATE streams SET archived_at = NOW() WHERE id = $1", [archived.id])
    const sealed = await seedStream(host.id, host.adminId)
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: sealed.id,
      workspaceId: host.id,
      ownerUserId: host.adminId,
      ownerUserKeyId: "e2ek_owner",
    })
    await StreamMemberRepository.insert(pool, host.id, dm.id, host.adminId)
    const copy = await StreamRepository.insert(pool, {
      id: streamId(),
      workspaceId: host.id,
      type: StreamTypes.CHANNEL,
      slug: "copied",
      displayName: "Copied",
      visibility: "public",
      createdBy: host.adminId,
      originWorkspaceId: workspaceId(),
    })

    const outcomes = await Promise.allSettled(
      [dm, thread, archived, sealed, copy].map((s) =>
        service.createInvite({ workspaceId: host.id, streamId: s.id, userId: host.adminId })
      )
    )

    expect({
      codes: outcomes.map((o) => (o.status === "rejected" ? (o.reason as { code: string }).code : "shared")),
      sent: cp.requests,
    }).toEqual({ codes: Array(5).fill(StreamConnectionErrorCodes.NOT_SHAREABLE), sent: [] })
  })

  test("should stop calling a channel shareable once the link's creator is demoted, deactivated, removed, or out of the private channel", async () => {
    const host = await seedWorkspace("Acme")
    const publicChannel = await seedStream(host.id, host.adminId)
    const privateChannel = await seedStream(host.id, host.adminId, StreamTypes.CHANNEL, "private")
    const [stillAdmin, demoted, deactivated, removed, leftChannel, neverMember] = await Promise.all(
      ["still", "demoted", "deactivated", "removed", "left", "never"].map((name) =>
        addTestMember(pool, host.id, `${name}-${host.id}`, "admin")
      )
    )
    for (const user of [stillAdmin, leftChannel])
      await StreamMemberRepository.insert(pool, host.id, privateChannel.id, user.id)
    for (const user of [stillAdmin, leftChannel, neverMember]) {
      await WorkspaceUserPermissionsRepository.upsert(pool, {
        workspaceId: host.id,
        workosUserId: user.workosUserId,
        roleSlugs: ["admin"],
        status: "active",
        lastEventAt: new Date(),
      })
    }
    await WorkspaceUserPermissionsRepository.upsert(pool, {
      workspaceId: host.id,
      workosUserId: demoted.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(),
    })
    await WorkspaceUserPermissionsRepository.upsert(pool, {
      workspaceId: host.id,
      workosUserId: deactivated.workosUserId,
      roleSlugs: ["admin"],
      status: "inactive",
      lastEventAt: new Date(),
    })
    await UserRepository.remove(pool, host.id, removed.id)
    await StreamMemberRepository.delete(pool, host.id, privateChannel.id, leftChannel.id)

    const shareable = async (streamId: string, invitedBy: string) =>
      (await service.describeChannel({ workspaceId: host.id, streamId, invitedBy })).shareable
    const answers = {
      stillAdmin: await shareable(privateChannel.id, stillAdmin.id),
      demoted: await shareable(publicChannel.id, demoted.id),
      deactivated: await shareable(publicChannel.id, deactivated.id),
      removed: await shareable(publicChannel.id, removed.id),
      leftChannel: await shareable(privateChannel.id, leftChannel.id),
      neverMember: await shareable(privateChannel.id, neverMember.id),
      neverMemberOnPublic: await shareable(publicChannel.id, neverMember.id),
    }

    expect(answers).toEqual({
      stillAdmin: true,
      demoted: false,
      deactivated: false,
      removed: false,
      leftChannel: false,
      neverMember: false,
      neverMemberOnPublic: true,
    })
  })

  test("should refuse every action from an admin demoted since signing in, before asking the control plane", async () => {
    const host = await seedWorkspace("Acme")
    const stream = await seedStream(host.id, host.adminId)
    const pending = snapshot(host, stream.id)
    await service.applySnapshot(pending)
    const demoted = await addTestMember(pool, host.id, `demoted-${host.id}`, "admin")
    await WorkspaceUserPermissionsRepository.upsert(pool, {
      workspaceId: host.id,
      workosUserId: demoted.workosUserId,
      roleSlugs: ["member"],
      status: "active",
      lastEventAt: new Date(),
    })
    const ids = { workspaceId: host.id, streamId: stream.id, userId: demoted.id }

    const outcomes = await Promise.allSettled([
      service.createInvite(ids),
      service.listForStream(ids),
      service.revokeInvite({ workspaceId: host.id, connectionId: pending.id, userId: demoted.id }),
      service.accept({ workspaceId: host.id, userId: demoted.id, token: "tok", visibility: "public" }),
      service.assertCanAccept({ workspaceId: host.id, userId: demoted.id }),
    ])

    expect(outcomes.map((o) => (o.status === "rejected" ? (o.reason as { status: number; code: string }) : o))).toEqual(
      Array(5).fill(expect.objectContaining({ status: 403, code: "FORBIDDEN" }))
    )
    expect(cp.requests).toEqual([])
  })

  test("should answer with the newer projection when the control plane's reply is already stale", async () => {
    const host = await seedWorkspace("Acme")
    const partner = await seedWorkspace("Globex")
    const stream = await seedStream(host.id, host.adminId)
    const active = activated(snapshot(host, stream.id), partner)
    const newer = { ...active, revision: active.revision + 1, partnerVisibility: "public" as const }
    await service.applySnapshot(newer)
    cp.respond(200, { snapshot: active })

    const accepted = await service.accept({
      workspaceId: partner.id,
      userId: partner.adminId,
      token: "tok_secret",
      visibility: "private",
    })

    expect(accepted).toEqual(seenBy(newer, "partner", host))
  })

  test("should keep the newer state when an older snapshot arrives late", async () => {
    const host = await seedWorkspace("Acme")
    const partner = await seedWorkspace("Globex")
    const stream = await seedStream(host.id, host.adminId)
    const invited = snapshot(host, stream.id)

    await service.applySnapshot(activated(invited, partner))
    await service.applySnapshot(invited)

    const listed = await StreamConnectionRepository.listLiveForStream(pool, host.id, stream.id)
    expect(listed.map((c) => ({ state: c.state, remote: c.remoteWorkspaceId }))).toEqual([
      { state: "active", remote: partner.id },
    ])
  })

  test("should name the channel and call it shareable only while it is an active, unencrypted channel with sharing on", async () => {
    const host = await seedWorkspace("Acme")
    const switchedOff = await seedWorkspace("Initech", "off")
    const channel = await seedStream(host.id, host.adminId)
    const dm = await seedStream(host.id, host.adminId, StreamTypes.DM)
    const archived = await seedStream(host.id, host.adminId)
    await pool.query("UPDATE streams SET archived_at = NOW() WHERE id = $1", [archived.id])
    const sealed = await seedStream(host.id, host.adminId)
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: sealed.id,
      workspaceId: host.id,
      ownerUserId: host.adminId,
      ownerUserKeyId: "e2ek_owner",
    })
    const offChannel = await seedStream(switchedOff.id, switchedOff.adminId)

    const inHost = { workspaceId: host.id, invitedBy: host.adminId }
    const answers = await Promise.all([
      service.describeChannel({ ...inHost, streamId: channel.id }),
      service.describeChannel({ ...inHost, streamId: dm.id }),
      service.describeChannel({ ...inHost, streamId: archived.id }),
      service.describeChannel({ ...inHost, streamId: sealed.id }),
      service.describeChannel({ ...inHost, streamId: streamId() }),
      service.describeChannel({ ...inHost, streamId: offChannel.id }),
      service.describeChannel({ workspaceId: switchedOff.id, streamId: offChannel.id, invitedBy: switchedOff.adminId }),
    ])

    const named = (stream: { slug: string | null }, shareable: boolean) => ({
      shareable,
      slug: stream.slug,
      displayName: "Launch",
    })
    const unknown = { shareable: false, slug: null, displayName: null }
    expect(answers).toEqual([
      named(channel, true),
      named(dm, false),
      named(archived, false),
      named(sealed, false),
      unknown,
      unknown,
      named(offChannel, false),
    ])
  })

  test("should hide every action while the workspace flag is off", async () => {
    const host = await seedWorkspace("Acme", "off")
    const stream = await seedStream(host.id, host.adminId)
    const ids = { workspaceId: host.id, streamId: stream.id, userId: host.adminId }

    const outcomes = await Promise.allSettled([
      service.createInvite(ids),
      service.listForStream(ids),
      service.revokeInvite({ workspaceId: host.id, connectionId: streamConnectionId(), userId: host.adminId }),
      service.accept({ workspaceId: host.id, userId: host.adminId, token: "tok", visibility: "public" }),
      service.assertCanAccept({ workspaceId: host.id, userId: host.adminId }),
    ])

    expect(outcomes.map((o) => (o.status === "rejected" ? (o.reason as { status: number; code: string }) : o))).toEqual(
      Array(5).fill(expect.objectContaining({ status: 404, code: StreamConnectionErrorCodes.DISABLED }))
    )
    expect(cp.requests).toEqual([])
  })

  describe("when a share is disconnected", () => {
    /** A host channel shared with a partner in this region, whose copy holds one thread. */
    async function seedShare() {
      const host = await seedWorkspace("Acme")
      const partner = await seedWorkspace("Globex")
      const channel = await seedStream(host.id, host.adminId)
      const copy = await StreamRepository.insert(pool, {
        id: channel.id,
        workspaceId: partner.id,
        type: StreamTypes.CHANNEL,
        slug: channel.slug!,
        displayName: "Launch",
        visibility: "private",
        createdBy: partner.adminId,
        originWorkspaceId: host.id,
      })
      const thread = await StreamRepository.insert(pool, {
        id: streamId(),
        workspaceId: partner.id,
        type: StreamTypes.THREAD,
        parentStreamId: channel.id,
        parentAnchorId: "msg_anchor",
        rootStreamId: channel.id,
        createdBy: partner.adminId,
        originWorkspaceId: host.id,
      })
      await StreamMemberRepository.insert(pool, partner.id, copy.id, partner.adminId)
      const active = activated(snapshot(host, channel.id), partner)
      await service.applySnapshot(active)
      return { host, partner, channel, copy, thread, active }
    }

    const ended = (connection: StreamConnectionSnapshot): StreamConnectionSnapshot => ({
      ...connection,
      revision: connection.revision + 1,
      state: "revoked",
    })

    /** The latest change the partner's admins were told about. */
    async function partnerTold(partner: { id: string; adminId: string }) {
      return (await connectionEvents([partner.id])).at(-1)
    }
    const partnerEvent = (
      partner: { id: string; adminId: string },
      channelId: string,
      connection: ReturnType<typeof seenBy>
    ) => ({
      workspaceId: partner.id,
      streamId: channelId,
      streamVisibility: "private",
      adminMemberUserIds: [partner.adminId],
      connection,
    })

    async function disconnectedAt(wsId: string, ids: string[]) {
      const streams = await StreamRepository.findByIds(pool, wsId, ids)
      return Object.fromEntries(streams.map((stream) => [stream.id, stream.disconnectedAt !== null]))
    }

    async function streamUpdates(wsId: string) {
      const result = await pool.query<{ stream_id: string; disconnected: boolean }>(
        `SELECT payload->>'streamId' AS stream_id, payload->'stream'->>'disconnectedAt' IS NOT NULL AS disconnected
         FROM outbox WHERE event_type = 'stream:updated' AND payload->>'workspaceId' = $1 ORDER BY id`,
        [wsId]
      )
      return result.rows.map((row) => `${row.stream_id}:${row.disconnected ? "frozen" : "thawed"}`)
    }

    test("should freeze the partner's copy and its threads for their viewers when the partner disconnects, and thaw them when the channel is shared again", async () => {
      const { host, partner, channel, thread, active } = await seedShare()
      cp.respond(200, { snapshot: ended(active) })

      const disconnected = await service.disconnect({
        workspaceId: partner.id,
        connectionId: active.id,
        userId: partner.adminId,
      })
      const frozen = await disconnectedAt(partner.id, [channel.id, thread.id])
      const hostChannel = await disconnectedAt(host.id, [channel.id])
      const frozenEvents = await streamUpdates(partner.id)
      const told = await partnerTold(partner)
      await service.applySnapshot(activated(snapshot(host, channel.id), partner))

      expect({
        disconnected,
        sent: cp.requests,
        told,
        frozen,
        hostChannel,
        frozenEvents: frozenEvents.toSorted(),
        thawed: await disconnectedAt(partner.id, [channel.id, thread.id]),
        thawEvents: (await streamUpdates(partner.id)).slice(frozenEvents.length).toSorted(),
      }).toEqual({
        disconnected: seenBy(ended(active), "partner", host),
        sent: [{ path: `/internal/stream-connections/${active.id}/disconnect`, body: { workspaceId: partner.id } }],
        told: partnerEvent(partner, channel.id, seenBy(ended(active), "partner", host)),
        frozen: { [channel.id]: true, [thread.id]: true },
        hostChannel: { [channel.id]: false },
        frozenEvents: [`${channel.id}:frozen`, `${thread.id}:frozen`].toSorted(),
        thawed: { [channel.id]: false, [thread.id]: false },
        thawEvents: [`${channel.id}:thawed`, `${thread.id}:thawed`].toSorted(),
      })
    })

    test("should refuse a partner member's write to the copy and its thread when the share is disconnected", async () => {
      const { partner, channel, thread, active } = await seedShare()
      const writeReason = (id: string) =>
        withTransaction(pool, (client) =>
          assertStreamWritable(client, {
            workspaceId: partner.id,
            streamId: id,
            principal: { kind: "user", userId: partner.adminId },
          })
        ).then(
          () => null,
          (error) => ({ status: error.status, code: error.code, reason: error.details?.reason })
        )
      const connected = { channel: await writeReason(channel.id), thread: await writeReason(thread.id) }
      cp.respond(200, { snapshot: ended(active) })

      await service.disconnect({ workspaceId: partner.id, connectionId: active.id, userId: partner.adminId })

      const refusal = (reason: string) => ({ status: 403, code: StreamErrorCodes.READ_ONLY, reason })
      expect({
        connected,
        disconnected: { channel: await writeReason(channel.id), thread: await writeReason(thread.id) },
      }).toEqual({
        connected: {
          channel: refusal(StreamReadOnlyReasons.SHARED_COPY),
          thread: refusal(StreamReadOnlyReasons.SHARED_COPY),
        },
        disconnected: {
          channel: refusal(StreamReadOnlyReasons.DISCONNECTED),
          thread: refusal(StreamReadOnlyReasons.DISCONNECTED),
        },
      })
    })

    test("should refuse the other side's files and their extractions on both sides while the share is ended, keep each side's own, and serve them again on a reconnect", async () => {
      const { host, partner, channel, thread, active } = await seedShare()
      const pat = await UserRepository.insertCopy(pool, {
        id: userId(),
        workspaceId: host.id,
        originWorkspaceId: partner.id,
        name: "Pat",
        slug: `pat-${partner.id.slice(-6).toLowerCase()}`,
      })
      await UserRepository.insertCopy(pool, {
        id: host.adminId,
        workspaceId: partner.id,
        originWorkspaceId: host.id,
        name: "Ada",
        slug: `ada-${host.id.slice(-6).toLowerCase()}`,
      })
      const persona = "persona_ariadne_copy"
      await ActorCopyRepository.upsert(pool, {
        workspaceId: partner.id,
        originWorkspaceId: host.id,
        actors: [{ id: persona, name: "Ariadne", avatarEmoji: null }],
      })
      const file = async (wsId: string, inStream: string, uploadedBy: string) => {
        const id = attachmentId()
        await AttachmentRepository.insert(pool, {
          id,
          workspaceId: wsId,
          streamId: inStream,
          uploadedBy,
          filename: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 12,
          storagePath: `${wsId}/${id}/notes.txt`,
          safetyStatus: "clean",
        })
        const msgId = messageId()
        await AttachmentRepository.attachToMessage(pool, wsId, [id], msgId, inStream)
        await AttachmentExtractionRepository.insert(pool, {
          id: extractionId(),
          attachmentId: id,
          workspaceId: wsId,
          contentType: "document",
          summary: "notes",
        })
        return { wsId, id, msgId }
      }
      const files = {
        hostFromPartner: await file(host.id, channel.id, pat!.id),
        hostOwn: await file(host.id, channel.id, host.adminId),
        partnerFromHost: await file(partner.id, thread.id, host.adminId),
        partnerFromHostAgent: await file(partner.id, channel.id, persona),
        partnerOwn: await file(partner.id, channel.id, partner.adminId),
      }
      const refused = async () => {
        const endedIds = new Set([
          ...(await AttachmentRepository.listFromEndedShare(pool, host.id, [
            files.hostFromPartner.id,
            files.hostOwn.id,
          ])),
          ...(await AttachmentRepository.listFromEndedShare(pool, partner.id, [
            files.partnerFromHost.id,
            files.partnerFromHostAgent.id,
            files.partnerOwn.id,
          ])),
        ])
        const searchable = new Set(
          [
            ...(await AttachmentRepository.searchWithExtractions(pool, {
              workspaceId: host.id,
              streamIds: [channel.id],
            })),
            ...(await AttachmentRepository.searchWithExtractions(pool, {
              workspaceId: partner.id,
              streamIds: [channel.id, thread.id],
            })),
          ].map((a) => a.id)
        )
        const withExtraction = new Map(
          (
            await Promise.all(
              [host.id, partner.id].map((wsId) =>
                AttachmentRepository.findByMessageIdsWithExtractions(
                  pool,
                  wsId,
                  Object.values(files)
                    .filter((f) => f.wsId === wsId)
                    .map((f) => f.msgId)
                )
              )
            )
          ).flatMap((byMessage) => [...byMessage.values()].flat().map((a) => [a.id, a.extraction !== null] as const))
        )
        return Object.fromEntries(
          Object.entries(files).map(([name, f]) => [
            name,
            { refused: endedIds.has(f.id), searchable: searchable.has(f.id), extracted: withExtraction.get(f.id) },
          ])
        )
      }

      const whileShared = await refused()
      await service.applySnapshot(ended(active))
      const whileEnded = await refused()
      await service.applySnapshot(activated(snapshot(host, channel.id), partner))

      expect({ whileShared, whileEnded, reconnected: await refused() }).toEqual({
        whileShared: {
          hostFromPartner: { refused: false, searchable: true, extracted: true },
          hostOwn: { refused: false, searchable: true, extracted: true },
          partnerFromHost: { refused: false, searchable: true, extracted: true },
          partnerFromHostAgent: { refused: false, searchable: true, extracted: true },
          partnerOwn: { refused: false, searchable: true, extracted: true },
        },
        whileEnded: {
          hostFromPartner: { refused: true, searchable: false, extracted: false },
          hostOwn: { refused: false, searchable: true, extracted: true },
          partnerFromHost: { refused: true, searchable: false, extracted: false },
          partnerFromHostAgent: { refused: true, searchable: false, extracted: false },
          partnerOwn: { refused: false, searchable: true, extracted: true },
        },
        reconnected: {
          hostFromPartner: { refused: false, searchable: true, extracted: true },
          hostOwn: { refused: false, searchable: true, extracted: true },
          partnerFromHost: { refused: false, searchable: true, extracted: true },
          partnerFromHostAgent: { refused: false, searchable: true, extracted: true },
          partnerOwn: { refused: false, searchable: true, extracted: true },
        },
      })
    })
  })
})
