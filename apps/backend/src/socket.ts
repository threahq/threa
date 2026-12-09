import type { Server, Socket, DefaultEventsMap } from "socket.io"
import crypto from "crypto"
import type { AuthService, SessionCookies } from "@threahq/backend-common"
import { createSocketAuthMiddleware } from "./lib/socket-auth"
import { socketConnectionId } from "./lib/id"
import { socketHandshakeIp } from "./lib/socket-ip"
import type { AccessLogService, AuditSubjectRef } from "./features/access-log"
import { SubscribeCoalescer, unionSubjectChunks } from "./features/access-log"
import {
  AGENT_SESSION_ABORT_EVENT,
  DEVICE_KEY_LENGTH,
  docAwarenessPayloadSchema,
  HEARTBEAT_INTERACTION_THROTTLE_MS,
} from "@threahq/types"
import { listAccessibleStreamIds, type StreamService } from "./features/streams"
import type { PushService } from "./features/push"
import type { UserSocketRegistry } from "./lib/user-socket-registry"
import { AgentSessionRepository, PersonaRepository } from "./features/agents"
import type { SessionAbortRegistry } from "./features/agents"
import { UserRepository, type WorkspaceService } from "./features/workspaces"
import { storeHeartbeatDevice } from "./features/device-context"
import {
  enqueueVisiblePreviewRefreshes,
  VISIBLE_REFRESH_MAX_IDS,
  VISIBLE_REPORT_MIN_INTERVAL_MS,
} from "./features/link-previews"
import { DOC_AWARENESS_RATE_BURST, DOC_AWARENESS_RATE_REFILL_PER_SEC } from "./features/docs"
import type { ThreaQueueManager } from "./lib/queue"
import { createTokenBucket } from "./lib/token-bucket"
import { docReadersGroup, groupToRoom, permissionRoomsFor } from "./lib/outbox"
import { isValidIanaTimezone } from "@threahq/backend-common"
import { HttpError } from "./lib/errors"
import { logger } from "./lib/logger"
import { wsConnectionsActive, wsConnectionDuration, wsMessagesTotal } from "./lib/observability"

/**
 * Normalize room to pattern for metrics.
 * Replaces IDs with placeholders section-by-section:
 * - ws:abc123 -> ws:{workspaceId}
 * - ws:abc123:stream:xyz789 -> ws:{workspaceId}:stream:{streamId}
 * - ws:abc123:stream:xyz789:thread:def456 -> ws:{workspaceId}:stream:{streamId}:thread:{threadId}
 */
function normalizeRoomPattern(room: string): string {
  return room
    .replace(/^ws:[\w]+/, "ws:{workspaceId}")
    .replace(/stream:[\w]+/, "stream:{streamId}")
    .replace(/thread:[\w]+/, "thread:{threadId}")
    .replace(/agent_session:[\w]+/, "agent_session:{sessionId}")
    .replace(/user:[\w]+/, "user:{userId}")
}

function extractWorkspaceId(room: string): string {
  const match = room.match(/^ws:([^:]+)/)
  return match ? match[1] : "-"
}

function docReadersRoom(workspaceId: string, docId: string): string {
  return groupToRoom(workspaceId, docReadersGroup(docId))
}

function isJoinAccessError(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 403 || error.status === 404)
}

/**
 * Typed `socket.data` for the main namespace. `workosUserId` is stamped by the
 * shared auth middleware (`lib/socket-auth`); `sconnId` is minted at connect and
 * is the access-log `auth_ref` correlating a connection's subscribe/unsubscribe
 * rows; `userId` (`usr_`) is stamped at the first room join that resolves the
 * workspace user.
 */
export interface MainSocketData {
  workosUserId: string
  userId?: string
  sconnId: string
}

type MainSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, MainSocketData>

interface JoinedRoomAudit {
  workspaceId: string
  roomPattern: string
  /** Actor for the paired unsubscribe row — the workspace user resolved at join. */
  actorUserId: string
  /** Subject refs recorded on subscribe; the unsubscribe row reuses them so the interval pairs. */
  subjects: AuditSubjectRef[]
}

type JoinCallback = (result: { ok: boolean; error?: string }) => void

interface HeartbeatPayload {
  focused?: boolean
  interacted?: boolean
  timezone?: string
  device?: unknown
}

interface PendingStreamJoin {
  room: string
  streamId: string
  roomPattern: string
  callback?: JoinCallback
}

const STREAM_JOIN_BATCH_MS = 10

interface SocketMetricsState {
  connectTime: bigint
  joinedRooms: Map<string, JoinedRoomAudit>
}

interface Dependencies {
  pool: import("pg").Pool
  authService: AuthService
  sessionCookies: SessionCookies
  streamService: StreamService
  pushService: PushService
  workspaceService: WorkspaceService
  userSocketRegistry: UserSocketRegistry
  /** Registry for graceful tool cancellation (e.g. workspace_research) — in-process sessions. */
  sessionAbortRegistry: SessionAbortRegistry
  /** For fanning viewport-nudge frames into visible-refresh jobs. */
  jobQueue: Pick<ThreaQueueManager, "send">
  accessLogService: AccessLogService
  subscribeCoalesceMs: number
}

/**
 * Derives a device key from user-agent.
 * Algorithm contract documented in @threahq/types (DEVICE_KEY_LENGTH).
 * Must match frontend's getDeviceKey (use-push-notifications.ts).
 */
export function deriveDeviceKey(userAgent: string | undefined): string {
  const input = userAgent || "unknown"
  return crypto.createHash("sha256").update(input).digest("hex").slice(0, DEVICE_KEY_LENGTH)
}

export function registerSocketHandlers(io: Server, deps: Dependencies) {
  const {
    pool,
    authService,
    sessionCookies,
    streamService,
    pushService,
    workspaceService,
    userSocketRegistry,
    sessionAbortRegistry,
    jobQueue,
    accessLogService,
    subscribeCoalesceMs,
  } = deps

  // Auth middleware is shared with the voice namespace — see lib/socket-auth
  io.use(createSocketAuthMiddleware({ authService, sessionCookies }))

  io.on("connection", (socket: MainSocket) => {
    const workosUserId = socket.data.workosUserId
    const sconnId = socketConnectionId()
    socket.data.sconnId = sconnId
    const ip = socketHandshakeIp(socket.handshake)
    const userAgent = socket.handshake.headers["user-agent"] ?? null
    userSocketRegistry.register(workosUserId, socket)
    logger.debug({ workosUserId, socketId: socket.id }, "Socket connected")

    const recordSubscribe = (params: {
      workspaceId: string
      actorUserId: string
      subjects: AuditSubjectRef[]
      outcome: "success" | "denied" | "error"
    }): void => {
      accessLogService.record({
        workspaceId: params.workspaceId,
        actorType: "user",
        actorId: params.actorUserId,
        authRef: sconnId,
        operation: "socket.subscribe",
        accessKind: "subscribe",
        outcome: params.outcome,
        subjects: params.subjects,
        // Stamped at the join instant, not at insert time — the fire-and-forget
        // insert lag would otherwise shrink the interval and exclude events
        // delivered while the row was in flight (under-approximation is the
        // wrong direction for breach scoping).
        occurredAt: new Date(),
        ip,
        userAgent,
      })
    }

    const recordUnsubscribe = (entry: {
      workspaceId: string
      actorUserId: string
      subjects: AuditSubjectRef[]
    }): void => {
      accessLogService.record({
        workspaceId: entry.workspaceId,
        actorType: "user",
        actorId: entry.actorUserId,
        authRef: sconnId,
        operation: "socket.unsubscribe",
        accessKind: "unsubscribe",
        outcome: "success",
        subjects: entry.subjects,
        occurredAt: new Date(),
        ip,
        userAgent,
      })
    }

    // Successful ws/stream joins coalesce into one subjects-array row per
    // (workspace, actor) window — the client bulk-joins its whole sidebar at
    // connect, which is one access fact with many subjects, not ~30 facts.
    // Denied joins and agent-session rooms bypass this (immediate rows).
    const subscribeCoalescer = new SubscribeCoalescer({
      flushMs: subscribeCoalesceMs,
      emit: (batch) => {
        accessLogService.record({
          workspaceId: batch.workspaceId,
          actorType: "user",
          actorId: batch.actorId,
          authRef: sconnId,
          operation: "socket.subscribe",
          accessKind: "subscribe",
          outcome: "success",
          subjects: batch.subjects,
          occurredAt: batch.occurredAt,
          ip,
          userAgent,
        })
      },
    })

    // Re-joining an already-open room (permission heal, redundant client join)
    // must not open a second interval — the original subscribe row still pairs
    // with the eventual unsubscribe.
    const trackJoin = (room: string, entry: JoinedRoomAudit, opts?: { immediate?: boolean }): void => {
      const rejoin = metricsState.joinedRooms.has(room)
      metricsState.joinedRooms.set(room, entry)
      if (rejoin) return
      // Agent-session rooms record immediately: their two-subject rows are the
      // shape reconstructDeliveredEvents excludes from stream-interval pairing,
      // so they must never merge into a coalesced batch row.
      if (opts?.immediate) {
        recordSubscribe({
          workspaceId: entry.workspaceId,
          actorUserId: entry.actorUserId,
          subjects: entry.subjects,
          outcome: "success",
        })
        return
      }
      subscribeCoalescer.add({
        workspaceId: entry.workspaceId,
        actorId: entry.actorUserId,
        subjects: entry.subjects,
      })
    }

    const metricsState: SocketMetricsState = {
      connectTime: process.hrtime.bigint(),
      joinedRooms: new Map(),
    }

    // Track the user room per workspace for auto-leave on workspace leave
    const userRooms = new Map<string, { userId: string; userRoom: string; appliedTimezone: string | null }>()

    // Latest valid device timezone reported by this connection's heartbeats.
    // Kept fresh so users.timezone always reflects where the user actually is —
    // async agent runs read it to ground "now" in the user's local time.
    let deviceTimezone: string | null = null

    // appliedTimezone tracks what this connection already wrote per workspace so
    // steady-state heartbeats never touch the DB; the conditional UPDATE in the
    // service makes a redundant write from a racing connection a no-op anyway.
    const syncDeviceTimezone = (wsId: string, entry: { userId: string; appliedTimezone: string | null }) => {
      const timezone = deviceTimezone
      if (!timezone || entry.appliedTimezone === timezone) return
      entry.appliedTimezone = timezone
      workspaceService.refreshUserTimezone(entry.userId, wsId, timezone).catch((err) => {
        logger.warn({ err, wsId, userId: entry.userId }, "Failed to refresh device timezone")
      })
    }

    const rejectStreamJoin = (
      wsId: string,
      actorUserId: string,
      join: PendingStreamJoin,
      outcome: "denied" | "error"
    ): void => {
      recordSubscribe({
        workspaceId: wsId,
        actorUserId,
        subjects: [{ type: "stream", id: join.streamId }],
        outcome,
      })
      socket.emit("error", { message: "Not authorized to join this stream" })
      wsMessagesTotal.inc({
        workspace_id: wsId,
        direction: "sent",
        event_type: "error",
        room_pattern: join.roomPattern,
      })
      join.callback?.({ ok: false, error: "Not authorized to join this stream" })
    }

    const flushStreamJoins = async (wsId: string, joins: PendingStreamJoin[]): Promise<void> => {
      let workspaceUser: Awaited<ReturnType<typeof UserRepository.findByWorkosUserIdInWorkspace>> = null
      let accessible = new Set<string>()
      let grantOnly = new Set<string>()
      try {
        workspaceUser = await UserRepository.findByWorkosUserIdInWorkspace(pool, wsId, workosUserId)
        if (workspaceUser) {
          const requested = joins.map((join) => join.streamId)
          accessible = await listAccessibleStreamIds(pool, wsId, workspaceUser.id, requested, { docGrants: false })
          grantOnly = await listAccessibleStreamIds(
            pool,
            wsId,
            workspaceUser.id,
            requested.filter((streamId) => !accessible.has(streamId))
          )
        }
      } catch (error) {
        logger.error({ error, workosUserId, wsId, rooms: joins.length }, "Unexpected error during stream room join")
        for (const join of joins) rejectStreamJoin(wsId, workspaceUser?.id ?? workosUserId, join, "error")
        return
      }
      // A subscribe recorded after disconnect's flushAll would never pair with an unsubscribe.
      if (socket.disconnected) return
      if (!workspaceUser) {
        for (const join of joins) rejectStreamJoin(wsId, workosUserId, join, "denied")
        return
      }
      socket.data.userId ??= workspaceUser.id

      const joinedStreamIds: string[] = []
      for (const join of joins) {
        const viaGrant = grantOnly.has(join.streamId)
        if (!accessible.has(join.streamId) && !viaGrant) {
          rejectStreamJoin(wsId, workspaceUser.id, join, "denied")
          continue
        }
        // A grant-only reader cannot read the doc's host, whose thread events ride the stream room.
        socket.join(viaGrant ? docReadersRoom(wsId, join.streamId) : join.room)
        wsConnectionsActive.inc({ workspace_id: wsId, room_pattern: join.roomPattern })
        trackJoin(join.room, {
          workspaceId: wsId,
          roomPattern: join.roomPattern,
          actorUserId: workspaceUser.id,
          subjects: [{ type: "stream", id: join.streamId }],
        })
        join.callback?.({ ok: true })
        if (!viaGrant) joinedStreamIds.push(join.streamId)
      }
      logger.debug(
        { workosUserId, wsId, joined: joinedStreamIds.length, requested: joins.length },
        "Joined stream rooms"
      )

      // Fire-and-forget: a refresh mid-run would otherwise show the agent card
      // at "0 steps" until the next live progress event; a failure only costs that.
      if (joinedStreamIds.length > 0) {
        void emitRunningSessionBootstraps(socket, { pool, wsId, streamIds: joinedStreamIds }).catch((err) => {
          logger.warn({ err, wsId }, "Failed to bootstrap running session progress on stream join")
        })
      }
    }

    // A reconnect re-joins every sidebar stream at once (~200 rooms). Resolving
    // each join on its own ran ~5 queries apiece and saturated the pool, so a
    // socket's stream joins within one window share one user lookup and one
    // access query.
    const pendingStreamJoins = new Map<string, PendingStreamJoin[]>()
    const enqueueStreamJoin = (wsId: string, join: PendingStreamJoin): void => {
      const pending = pendingStreamJoins.get(wsId)
      if (pending) {
        pending.push(join)
        return
      }
      pendingStreamJoins.set(wsId, [join])
      setTimeout(() => {
        const joins = pendingStreamJoins.get(wsId) ?? []
        pendingStreamJoins.delete(wsId)
        void flushStreamJoins(wsId, joins).catch((err) => {
          logger.error({ err, wsId }, "Failed to flush stream room joins")
        })
      }, STREAM_JOIN_BATCH_MS)
    }

    socket.on("join", async (room: string, callback?: JoinCallback) => {
      // Room names must be id-shaped: their segments land in audit subjects,
      // the workspace_id column, and metrics labels. An attacker-controlled
      // free-text segment must never reach the content-free access log
      // (design §5), so garbage rooms are rejected before anything records.
      if (typeof room !== "string" || !/^[A-Za-z0-9:_-]{1,256}$/.test(room)) {
        callback?.({ ok: false, error: "Invalid room" })
        return
      }
      const workspaceId = extractWorkspaceId(room)
      const roomPattern = normalizeRoomPattern(room)
      wsMessagesTotal.inc({
        workspace_id: workspaceId,
        direction: "received",
        event_type: "join",
        room_pattern: roomPattern,
      })

      // Workspace room: ws:${workspaceId}
      const workspaceMatch = room.match(/^ws:([^:]+)$/)
      if (workspaceMatch) {
        const wsId = workspaceMatch[1]
        const workspaceUser = await UserRepository.findByWorkosUserIdInWorkspace(pool, wsId, workosUserId)
        if (!workspaceUser) {
          // Authenticated non-member: a cross-workspace probe. Log the denial
          // (attempted access is a first-class event, design §2) with the WorkOS
          // user id as actor — no workspace user resolves here, mirroring the HTTP
          // boundary's authUser fallback.
          recordSubscribe({
            workspaceId: wsId,
            actorUserId: workosUserId,
            subjects: [{ type: "workspace", id: wsId }],
            outcome: "denied",
          })
          socket.emit("error", { message: "Not authorized to join this workspace" })
          wsMessagesTotal.inc({ workspace_id: wsId, direction: "sent", event_type: "error", room_pattern: roomPattern })
          callback?.({ ok: false, error: "Not authorized to join this workspace" })
          return
        }
        socket.join(room)

        // Auto-join user room for targeted event delivery (activity, commands, read state)
        const userRoom = `ws:${wsId}:user:${workspaceUser.id}`
        socket.join(userRoom)

        // Auto-join permission rooms for permission-scoped delivery (e.g.
        // invitation lifecycle → members:write). Derived from the member's role,
        // mirroring requireWorkspacePermission's role fallback, so a non-admin
        // never receives invitee identity. A role change while connected moves
        // the sockets through the user room when its workspace_user event
        // broadcasts; a re-join re-derives the set too. The catch-up path
        // derives the role per request, so it is always current.
        const permissionRooms = permissionRoomsFor(wsId, workspaceUser.role)
        for (const stale of permissionRooms.stale) socket.leave(stale)
        for (const held of permissionRooms.held) socket.join(held)
        socket.data.userId ??= workspaceUser.id
        const roomEntry = { userId: workspaceUser.id, userRoom, appliedTimezone: null }
        userRooms.set(wsId, roomEntry)
        syncDeviceTimezone(wsId, roomEntry)

        // Upsert session for push notification suppression (only when push is enabled).
        // Don't set focused — the first heartbeat (emitted immediately on connect)
        // will report the correct document.hasFocus() state.
        if (pushService.isEnabled()) {
          const deviceKey = deriveDeviceKey(socket.handshake.headers["user-agent"])
          pushService.upsertSession({ workspaceId: wsId, userId: workspaceUser.id, deviceKey }).catch((err) => {
            logger.warn({ err, wsId, userId: workspaceUser.id }, "Failed to upsert user session on join")
          })
        }

        wsConnectionsActive.inc({ workspace_id: wsId, room_pattern: roomPattern })
        const wsSubjects: AuditSubjectRef[] = [{ type: "workspace", id: wsId }]
        trackJoin(room, {
          workspaceId: wsId,
          roomPattern,
          actorUserId: workspaceUser.id,
          subjects: wsSubjects,
        })

        logger.debug({ workosUserId, room, userRoom }, "Joined workspace room")
        callback?.({ ok: true })
        return
      }

      // Stream room: ws:${workspaceId}:stream:${streamId}
      const streamMatch = room.match(/^ws:([^:]+):stream:(.+)$/)
      if (streamMatch) {
        const [, wsId, streamId] = streamMatch
        enqueueStreamJoin(wsId, { room, streamId, roomPattern, callback })
        return
      }

      // Agent session room: ws:${workspaceId}:agent_session:${sessionId}
      const sessionMatch = room.match(/^ws:([^:]+):agent_session:(.+)$/)
      if (sessionMatch) {
        const [, wsId, agentSessionId] = sessionMatch
        const session = await AgentSessionRepository.findById(pool, wsId, agentSessionId)
        if (!session) {
          recordSubscribe({
            workspaceId: wsId,
            actorUserId: workosUserId,
            subjects: [{ type: "agent_session", id: agentSessionId }],
            outcome: "denied",
          })
          socket.emit("error", { message: "Session not found" })
          wsMessagesTotal.inc({ workspace_id: wsId, direction: "sent", event_type: "error", room_pattern: roomPattern })
          callback?.({ ok: false, error: "Session not found" })
          return
        }
        const workspaceUser = await UserRepository.findByWorkosUserIdInWorkspace(pool, wsId, workosUserId)
        if (!workspaceUser) {
          // The session was fetched before the caller's membership in wsId was
          // proven — recording its streamId would leak the workspace's
          // identifier into a non-member's probe audit rows.
          // Denied rows carry only the session id the prober supplied.
          recordSubscribe({
            workspaceId: wsId,
            actorUserId: workosUserId,
            subjects: [{ type: "agent_session", id: agentSessionId }],
            outcome: "denied",
          })
          socket.emit("error", { message: "Not authorized to join this session" })
          wsMessagesTotal.inc({ workspace_id: wsId, direction: "sent", event_type: "error", room_pattern: roomPattern })
          callback?.({ ok: false, error: "Not authorized to join this session" })
          return
        }
        socket.data.userId ??= workspaceUser.id
        try {
          await streamService.validateStreamAccess(session.streamId, wsId, workspaceUser.id)
        } catch (error) {
          const accessDenied = isJoinAccessError(error)
          if (!accessDenied) {
            logger.error(
              { error, workosUserId, room, wsId, streamId: session.streamId },
              "Unexpected error during agent session room join"
            )
          }
          // Same rule as above: validation failed, so the session's stream is
          // not proven to belong to wsId — no stream ref on the denial row.
          recordSubscribe({
            workspaceId: wsId,
            actorUserId: workspaceUser.id,
            subjects: [{ type: "agent_session", id: agentSessionId }],
            outcome: accessDenied ? "denied" : "error",
          })
          socket.emit("error", { message: "Not authorized to join this session" })
          wsMessagesTotal.inc({ workspace_id: wsId, direction: "sent", event_type: "error", room_pattern: roomPattern })
          callback?.({ ok: false, error: "Not authorized to join this session" })
          return
        }
        socket.join(room)
        wsConnectionsActive.inc({ workspace_id: wsId, room_pattern: roomPattern })
        // Validation proved the session's stream belongs to wsId — the stream
        // ref is safe to record from here on.
        trackJoin(
          room,
          {
            workspaceId: wsId,
            roomPattern,
            actorUserId: workspaceUser.id,
            subjects: [
              { type: "agent_session", id: agentSessionId },
              { type: "stream", id: session.streamId },
            ],
          },
          { immediate: true }
        )
        logger.debug({ workosUserId, room }, "Joined agent session room")
        callback?.({ ok: true })
        return
      }

      socket.emit("error", { message: "Invalid room format" })
      wsMessagesTotal.inc({
        workspace_id: workspaceId,
        direction: "sent",
        event_type: "error",
        room_pattern: roomPattern,
      })
      callback?.({ ok: false, error: "Invalid room format" })
    })

    socket.on("leave", (room: string) => {
      const workspaceId = extractWorkspaceId(room)
      const roomPattern = normalizeRoomPattern(room)
      wsMessagesTotal.inc({
        workspace_id: workspaceId,
        direction: "received",
        event_type: "leave",
        room_pattern: roomPattern,
      })

      socket.leave(room)
      const leftStream = room.match(/^ws:([^:]+):stream:(.+)$/)
      if (leftStream) socket.leave(docReadersRoom(leftStream[1], leftStream[2]))

      // Auto-leave user + permission rooms when leaving a workspace room
      const wsMatch = room.match(/^ws:([^:]+)$/)
      if (wsMatch) {
        const wsId = wsMatch[1]
        const entry = userRooms.get(wsId)
        if (entry) {
          socket.leave(entry.userRoom)
          for (const permissionRoom of permissionRoomsFor(wsId, null).stale) socket.leave(permissionRoom)
          userRooms.delete(wsId)
        }
      }

      // Track metrics
      const roomInfo = metricsState.joinedRooms.get(room)
      if (roomInfo) {
        wsConnectionsActive.dec({ workspace_id: roomInfo.workspaceId, room_pattern: roomInfo.roomPattern })
        // A pending batch may still hold this room's subscribe — flush first so
        // the unsubscribe row can never precede the row it closes.
        subscribeCoalescer.flushAll()
        recordUnsubscribe(roomInfo)
        metricsState.joinedRooms.delete(room)
      }

      logger.debug({ workosUserId, room }, "Left room")
    })

    // Graceful session Stop: cancels the in-flight LLM iteration and any running
    // tool, then lets the loop finish with whatever it holds (a partial reply, or
    // none). Works for any running session regardless of which tool is active —
    // NOT the same as deleting/superseding the session, which uses shouldAbort.
    // The wire event keeps its `research:abort` name for client compat.
    socket.on(
      AGENT_SESSION_ABORT_EVENT,
      async (
        payload: { sessionId?: string; workspaceId?: string },
        callback?: (result: { ok: boolean; error?: string }) => void
      ) => {
        const sessionId = payload?.sessionId
        const workspaceIdFromPayload = payload?.workspaceId
        if (!sessionId || !workspaceIdFromPayload) {
          callback?.({ ok: false, error: "sessionId and workspaceId required" })
          return
        }
        try {
          const session = await AgentSessionRepository.findById(pool, workspaceIdFromPayload, sessionId)
          if (!session) {
            callback?.({ ok: false, error: "Session not found" })
            return
          }
          const workspaceUser = await UserRepository.findByWorkosUserIdInWorkspace(
            pool,
            workspaceIdFromPayload,
            workosUserId
          )
          if (!workspaceUser) {
            callback?.({ ok: false, error: "Not authorized" })
            return
          }
          try {
            await streamService.validateStreamAccess(session.streamId, workspaceIdFromPayload, workspaceUser.id)
          } catch (error) {
            if (!isJoinAccessError(error)) {
              logger.error(
                { error, workosUserId, sessionId, streamId: session.streamId },
                "Unexpected error during session abort auth check"
              )
            }
            callback?.({ ok: false, error: "Not authorized" })
            return
          }
          // Route the abort by ownership recorded on the session itself, not by
          // a runtime-registry lookup (which would misroute once the owning EIK
          // is revoked while its turn still runs): an enclave-owned session
          // carries a callback token hash, set only on the claim path. Record
          // the request on the session row — the enclave consumes it on its next
          // session heartbeat (§2.7: no inbound cancel route). An in-process turn
          // lives in this server's abort registry. Both are graceful — the turn
          // wraps up with whatever it has rather than failing.
          const aborted = session.callbackTokenHash
            ? await AgentSessionRepository.requestAbort(pool, workspaceIdFromPayload, sessionId)
            : sessionAbortRegistry.abort(sessionId, "user_abort")
          wsMessagesTotal.inc({
            workspace_id: workspaceIdFromPayload,
            direction: "received",
            event_type: AGENT_SESSION_ABORT_EVENT,
            room_pattern: "ws:{workspaceId}:agent_session:{sessionId}",
          })
          logger.info({ sessionId, workosUserId, aborted }, "Session abort dispatched")
          callback?.({ ok: aborted, error: aborted ? undefined : "No running session to abort" })
        } catch (err) {
          logger.warn({ err, sessionId }, "Session abort handler failed")
          callback?.({ ok: false, error: "Abort failed" })
        }
      }
    )

    let lastHeartbeatAt = 0
    // Reports from one connection store in arrival order: a doc-open report must not lose to the
    // opening click's earlier report finishing later.
    let deviceStore = Promise.resolve()
    // Interaction-driven heartbeats bypass the throttle: the client only emits
    // them on the first interaction after a quiet stretch, and we want the
    // backend to learn about renewed activity within seconds, not up to 30s.
    socket.on("heartbeat", (payload?: HeartbeatPayload) => {
      // Device-timezone refresh runs before the push gate — it must work even
      // when push is disabled. Validate only on change; steady-state heartbeats
      // repeat the same string.
      if (
        typeof payload?.timezone === "string" &&
        payload.timezone !== deviceTimezone &&
        isValidIanaTimezone(payload.timezone)
      ) {
        deviceTimezone = payload.timezone
        for (const [wsId, entry] of userRooms) syncDeviceTimezone(wsId, entry)
      }

      const interacted = payload?.interacted === true
      const targets = Array.from(userRooms, ([workspaceId, entry]) => ({ workspaceId, userId: entry.userId }))
      deviceStore = deviceStore.then(() => storeHeartbeatDevice(pool, { device: payload?.device, interacted }, targets))

      if (!pushService.isEnabled()) return
      const now = Date.now()
      if (!interacted && now - lastHeartbeatAt < HEARTBEAT_INTERACTION_THROTTLE_MS) return
      lastHeartbeatAt = now
      const deviceKey = deriveDeviceKey(socket.handshake.headers["user-agent"])
      const focused = payload?.focused === true
      const entries = Array.from(userRooms, ([wsId, entry]) => ({
        workspaceId: wsId,
        userId: entry.userId,
        deviceKey,
      }))
      if (entries.length === 0) return
      pushService.upsertSessionsBatch(entries, { focused, interacted }).catch((err) => {
        logger.warn({ err }, "Failed to upsert sessions on heartbeat")
      })
    })

    // Viewport nudge: the client reports which provider preview cards are on
    // screen so the worker can run a conditional (ETag-gated) refresh for repos
    // no webhook covers. Best-effort by design — invalid or throttled frames
    // are dropped silently, the client re-reports on its next flush. Membership
    // check is the userRooms entry: it only exists after a successful
    // permission-checked workspace room join.
    let lastVisibleReportAt = 0
    socket.on("previews:visible", (payload?: { workspaceId?: string; previewIds?: string[] }) => {
      const workspaceId = payload?.workspaceId
      if (typeof workspaceId !== "string" || !userRooms.has(workspaceId)) return
      if (!Array.isArray(payload?.previewIds) || payload.previewIds.length === 0) return

      const now = Date.now()
      if (now - lastVisibleReportAt < VISIBLE_REPORT_MIN_INTERVAL_MS) return
      lastVisibleReportAt = now

      const previewIds = payload.previewIds
        .filter((id): id is string => typeof id === "string" && id.length > 0)
        .slice(0, VISIBLE_REFRESH_MAX_IDS)
      if (previewIds.length === 0) return

      enqueueVisiblePreviewRefreshes(jobQueue, workspaceId, previewIds).catch((err) => {
        logger.warn({ err, workspaceId }, "Failed to enqueue visible preview refreshes")
      })
    })

    // Awareness is exempt from INV-4 on purpose: a caret frame has no domain write behind it, nothing replays it, and it is
    // stale by the time an outbox dispatcher would read it, so it is relayed directly and never persisted. A socket holds a
    // doc room only after an access-checked join, so membership still gates the relay.
    const docAwarenessBucket = createTokenBucket(DOC_AWARENESS_RATE_BURST, DOC_AWARENESS_RATE_REFILL_PER_SEC)
    socket.on("doc:awareness", (payload: unknown) => {
      const parsed = docAwarenessPayloadSchema.safeParse(payload)
      if (!parsed.success) return
      const rooms = [
        `ws:${parsed.data.workspaceId}:stream:${parsed.data.docId}`,
        docReadersRoom(parsed.data.workspaceId, parsed.data.docId),
      ]
      if (!rooms.some((room) => socket.rooms.has(room)) || !docAwarenessBucket.take()) return
      socket.to(rooms).emit("doc:awareness", parsed.data)
    })

    // Liveness probe for client-initiated zombie-socket detection on resume.
    // Distinct from socket.io's transport-level ping so we can ack synchronously
    // without coupling to the native pingTimeout cycle.
    socket.on("health:ping", (callback?: (result: { ok: true }) => void) => {
      callback?.({ ok: true })
    })

    socket.on("disconnect", () => {
      userSocketRegistry.unregister(workosUserId, socket)

      const connectionDurationSeconds = Number(process.hrtime.bigint() - metricsState.connectTime) / 1e9
      const workspaceIds = new Set<string>()

      // A join within the coalescing window must flush before its close is
      // written, or the interval would close before it opened.
      subscribeCoalescer.flushAll()
      // One coalesced unsubscribe row per (workspace, actor) closes every room
      // this connection held — the batch twin of the coalesced subscribe.
      // Agent-session rooms close individually: merging their agent_session ref
      // into a batch row would make reconstructDeliveredEvents skip that row as
      // a stream-interval closer, leaving intervals open forever.
      const batchCloses = new Map<string, { workspaceId: string; actorUserId: string; lists: AuditSubjectRef[][] }>()
      for (const [, roomInfo] of metricsState.joinedRooms) {
        wsConnectionsActive.dec({ workspace_id: roomInfo.workspaceId, room_pattern: roomInfo.roomPattern })
        workspaceIds.add(roomInfo.workspaceId)
        if (roomInfo.subjects.some((s) => s.type === "agent_session")) {
          recordUnsubscribe(roomInfo)
          continue
        }
        const key = `${roomInfo.workspaceId} ${roomInfo.actorUserId}`
        const group = batchCloses.get(key)
        if (group) group.lists.push(roomInfo.subjects)
        else
          batchCloses.set(key, {
            workspaceId: roomInfo.workspaceId,
            actorUserId: roomInfo.actorUserId,
            lists: [roomInfo.subjects],
          })
      }
      for (const group of batchCloses.values()) {
        for (const chunk of unionSubjectChunks(group.lists)) {
          recordUnsubscribe({ workspaceId: group.workspaceId, actorUserId: group.actorUserId, subjects: chunk })
        }
      }

      for (const workspaceId of workspaceIds) {
        wsConnectionDuration.observe({ workspace_id: workspaceId }, connectionDurationSeconds)
      }

      metricsState.joinedRooms.clear()
      logger.debug({ workosUserId, socketId: socket.id }, "Socket disconnected")
    })
  })
}

/**
 * Emits `agent_session:progress` to a freshly-joined socket for every running
 * session in the joined streams, with DB-derived counts, so the frontend's
 * agent-activity store populates as if a live progress event had arrived.
 *
 * Channel-mention sessions live in a thread stream, not the channel itself, so
 * a channel join bootstraps nothing; the thread join does.
 */
async function emitRunningSessionBootstraps(
  socket: Socket,
  params: { pool: import("pg").Pool; wsId: string; streamIds: string[] }
): Promise<void> {
  const { pool, wsId, streamIds } = params
  // Null before the first step fires; the next live progress event populates the entry.
  const sessions = (await AgentSessionRepository.findRunningByStreams(pool, wsId, streamIds)).filter(
    (session) => session.currentStepType
  )
  if (sessions.length === 0) return

  const [counts, personas] = await Promise.all([
    AgentSessionRepository.countStepsBySessions(
      pool,
      wsId,
      sessions.map((session) => session.id)
    ),
    PersonaRepository.findByIds(
      pool,
      wsId,
      sessions.map((session) => session.personaId)
    ),
  ])
  const personaNames = new Map(personas.map((persona) => [persona.id, persona.name]))

  for (const session of sessions) {
    const count = counts.get(session.id)
    socket.emit("agent_session:progress", {
      workspaceId: wsId,
      streamId: session.streamId,
      sessionId: session.id,
      triggerMessageId: session.triggerMessageId,
      personaName: personaNames.get(session.personaId) ?? "Agent",
      stepCount: count?.stepCount ?? 0,
      messageCount: count?.messageCount ?? 0,
      currentStepType: session.currentStepType,
      threadStreamId: undefined,
    })
  }
}
