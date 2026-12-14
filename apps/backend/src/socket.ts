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
import type { User, WorkspaceService } from "./features/workspaces"
import { findWorkspaceMember } from "./features/workspace-authz"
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
import { isValidIanaTimezone, withSystemScope, withWorkspaceScope, workspaceIdOf } from "@threahq/backend-common"
import { HttpError } from "./lib/errors"
import { logger } from "./lib/logger"
import { wsConnectionsActive, wsConnectionDuration, wsMessagesTotal } from "./lib/observability"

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

function packetWorkspaceId([event, first]: unknown[]): string | null {
  if ((event === "join" || event === "leave") && typeof first === "string") {
    const workspaceId = extractWorkspaceId(first)
    return workspaceId === "-" ? null : workspaceId
  }
  return workspaceIdOf(first)
}

function docReadersRoom(workspaceId: string, docId: string): string {
  return groupToRoom(workspaceId, docReadersGroup(docId))
}

function isJoinAccessError(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 403 || error.status === 404)
}

export interface MainSocketData {
  workosUserId: string
  userId?: string
  sconnId: string
}

type MainSocket = Socket<DefaultEventsMap, DefaultEventsMap, DefaultEventsMap, MainSocketData>

interface JoinedRoomAudit {
  workspaceId: string
  roomPattern: string
  actorUserId: string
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
  sessionAbortRegistry: SessionAbortRegistry
  jobQueue: Pick<ThreaQueueManager, "send">
  accessLogService: AccessLogService
  subscribeCoalesceMs: number
}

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

  io.use(createSocketAuthMiddleware({ authService, sessionCookies }))

  io.on("connection", (socket: MainSocket) => {
    socket.use((packet, next) => {
      const workspaceId = packetWorkspaceId(packet)
      if (workspaceId) withWorkspaceScope(workspaceId, next)
      else next()
    })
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

    const trackJoin = (room: string, entry: JoinedRoomAudit, opts?: { immediate?: boolean }): void => {
      const rejoin = metricsState.joinedRooms.has(room)
      metricsState.joinedRooms.set(room, entry)
      if (rejoin) return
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

    const userRooms = new Map<string, { userId: string; userRoom: string; appliedTimezone: string | null }>()

    const joinEvictableUserRoom = (wsId: string, userId: string): string => {
      const userRoom = `ws:${wsId}:user:${userId}`
      socket.join(userRoom)
      return userRoom
    }

    const pruneEvictedWorkspaces = (): void => {
      for (const [wsId, entry] of userRooms) if (!socket.rooms.has(entry.userRoom)) userRooms.delete(wsId)
    }

    let deviceTimezone: string | null = null

    const syncDeviceTimezone = (wsId: string, entry: { userId: string; appliedTimezone: string | null }) => {
      const timezone = deviceTimezone
      if (!timezone || entry.appliedTimezone === timezone) return
      entry.appliedTimezone = timezone
      withWorkspaceScope(wsId, () => workspaceService.refreshUserTimezone(entry.userId, wsId, timezone)).catch(
        (err) => {
          logger.warn({ err, wsId, userId: entry.userId }, "Failed to refresh device timezone")
        }
      )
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
      let workspaceUser: User | null = null
      let accessible = new Set<string>()
      let grantOnly = new Set<string>()
      try {
        workspaceUser = (await findWorkspaceMember(pool, wsId, workosUserId))?.user ?? null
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
      if (socket.disconnected) return
      if (!workspaceUser) {
        for (const join of joins) rejectStreamJoin(wsId, workosUserId, join, "denied")
        return
      }
      socket.data.userId ??= workspaceUser.id
      joinEvictableUserRoom(wsId, workspaceUser.id)

      const joinedStreamIds: string[] = []
      for (const join of joins) {
        const viaGrant = grantOnly.has(join.streamId)
        if (!accessible.has(join.streamId) && !viaGrant) {
          rejectStreamJoin(wsId, workspaceUser.id, join, "denied")
          continue
        }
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

      if (joinedStreamIds.length > 0) {
        void emitRunningSessionBootstraps(socket, { pool, wsId, streamIds: joinedStreamIds }).catch((err) => {
          logger.warn({ err, wsId }, "Failed to bootstrap running session progress on stream join")
        })
      }
    }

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

      const workspaceMatch = room.match(/^ws:([^:]+)$/)
      if (workspaceMatch) {
        const wsId = workspaceMatch[1]
        const member = await findWorkspaceMember(pool, wsId, workosUserId)
        if (!member) {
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
        const workspaceUser = member.user
        socket.join(room)

        const userRoom = joinEvictableUserRoom(wsId, workspaceUser.id)

        const permissionRooms = permissionRoomsFor(wsId, member.permissions)
        for (const stale of permissionRooms.stale) socket.leave(stale)
        for (const held of permissionRooms.held) socket.join(held)
        socket.data.userId ??= workspaceUser.id
        const roomEntry = { userId: workspaceUser.id, userRoom, appliedTimezone: null }
        userRooms.set(wsId, roomEntry)
        syncDeviceTimezone(wsId, roomEntry)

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

      const streamMatch = room.match(/^ws:([^:]+):stream:(.+)$/)
      if (streamMatch) {
        const [, wsId, streamId] = streamMatch
        enqueueStreamJoin(wsId, { room, streamId, roomPattern, callback })
        return
      }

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
        const workspaceUser = (await findWorkspaceMember(pool, wsId, workosUserId))?.user
        if (!workspaceUser) {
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
        joinEvictableUserRoom(wsId, workspaceUser.id)
        wsConnectionsActive.inc({ workspace_id: wsId, room_pattern: roomPattern })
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

      const wsMatch = room.match(/^ws:([^:]+)$/)
      if (wsMatch) {
        const wsId = wsMatch[1]
        const entry = userRooms.get(wsId)
        if (entry) {
          socket.leave(entry.userRoom)
          for (const permissionRoom of permissionRoomsFor(wsId, []).stale) socket.leave(permissionRoom)
          userRooms.delete(wsId)
        }
      }

      const roomInfo = metricsState.joinedRooms.get(room)
      if (roomInfo) {
        wsConnectionsActive.dec({ workspace_id: roomInfo.workspaceId, room_pattern: roomInfo.roomPattern })
        subscribeCoalescer.flushAll()
        recordUnsubscribe(roomInfo)
        metricsState.joinedRooms.delete(room)
      }

      logger.debug({ workosUserId, room }, "Left room")
    })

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
          const workspaceUser = (await findWorkspaceMember(pool, workspaceIdFromPayload, workosUserId))?.user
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
    let deviceStore = Promise.resolve()
    const onHeartbeat = (payload?: HeartbeatPayload) => {
      pruneEvictedWorkspaces()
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
    }
    socket.on("heartbeat", (payload?: HeartbeatPayload) => withSystemScope(() => onHeartbeat(payload)))

    let lastVisibleReportAt = 0
    socket.on("previews:visible", (payload?: { workspaceId?: string; previewIds?: string[] }) => {
      const workspaceId = payload?.workspaceId
      pruneEvictedWorkspaces()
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

    socket.on("health:ping", (callback?: (result: { ok: true }) => void) => {
      callback?.({ ok: true })
    })

    socket.on("disconnect", () => {
      userSocketRegistry.unregister(workosUserId, socket)

      const connectionDurationSeconds = Number(process.hrtime.bigint() - metricsState.connectTime) / 1e9
      const workspaceIds = new Set<string>()

      subscribeCoalescer.flushAll()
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

async function emitRunningSessionBootstraps(
  socket: Socket,
  params: { pool: import("pg").Pool; wsId: string; streamIds: string[] }
): Promise<void> {
  const { pool, wsId, streamIds } = params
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
