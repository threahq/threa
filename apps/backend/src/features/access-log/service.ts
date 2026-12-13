import { isIP } from "net"
import type { Pool } from "pg"
import { withSystemScope, withWorkspaceScope, type Querier } from "../../db"
import { logger } from "../../lib/logger"
import { accessLogId } from "../../lib/id"
import { safeErrorCode } from "../../lib/errors"
import {
  AccessLogRepository,
  type AccessLogRow,
  type DeliveredEvent,
  type ListByActorParams,
  type ListBySubjectParams,
  type AccessLogPageRow,
  type ListWorkspacePageParams,
  type ReconstructDeliveredParams,
} from "./repository"
import { capSubjects, type AuditSubjectRef } from "./subjects"
import type { AccessKind, AccessLogOperation, AccessOutcome, ActorType } from "./operations"

const REQUEST_ID_SHAPE = /^[A-Za-z0-9._:-]{1,128}$/

export interface AccessLogEntry {
  workspaceId: string | null
  occurredAt?: Date
  actorType: ActorType
  actorId: string
  onBehalfOfUserId?: string | null
  authRef?: string | null
  operation: AccessLogOperation
  accessKind: AccessKind
  outcome: AccessOutcome
  subjects?: AuditSubjectRef[] | null
  detail?: Record<string, unknown> | null
  ip?: string | null
  userAgent?: string | null
  requestId?: string | null
}

export class AccessLogService {
  private readonly pool: Pool
  private readonly inFlight = new Set<Promise<void>>()

  constructor(deps: { pool: Pool }) {
    this.pool = deps.pool
  }

  record(entry: AccessLogEntry): void {
    const insert = () => this.insert(this.pool, entry)
    const p = (entry.workspaceId ? withWorkspaceScope(entry.workspaceId, insert) : withSystemScope(insert))
      .catch((err) => {
        logger.error({ errorCode: safeErrorCode(err), operation: entry.operation }, "access-log insert failed")
      })
      .finally(() => {
        this.inFlight.delete(p)
      })
    this.inFlight.add(p)
  }

  async drain(timeoutMs = 2000): Promise<void> {
    if (this.inFlight.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      Promise.allSettled([...this.inFlight]),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
      }),
    ])
    clearTimeout(timer)
  }

  async recordSync(querier: Querier, entry: AccessLogEntry): Promise<void> {
    await this.insert(querier, entry)
  }

  private insert(querier: Querier, entry: AccessLogEntry): Promise<void> {
    return AccessLogRepository.insert(querier, {
      id: accessLogId(),
      ...entry,
      workspaceId: entry.workspaceId != null ? entry.workspaceId.slice(0, 256) : entry.workspaceId,
      actorId: entry.actorId.slice(0, 256),
      authRef: entry.authRef != null ? entry.authRef.slice(0, 256) : entry.authRef,
      ip: entry.ip != null && isIP(entry.ip) !== 0 ? entry.ip : null,
      requestId: entry.requestId != null && REQUEST_ID_SHAPE.test(entry.requestId) ? entry.requestId : null,
      subjects: entry.subjects != null ? capSubjects(entry.subjects) : entry.subjects,
    })
  }

  listByActor(params: ListByActorParams): Promise<AccessLogRow[]> {
    return AccessLogRepository.listByActor(this.pool, params)
  }

  listBySubject(params: ListBySubjectParams): Promise<AccessLogRow[]> {
    return AccessLogRepository.listBySubject(this.pool, params)
  }

  listWorkspacePage(params: ListWorkspacePageParams): Promise<AccessLogPageRow[]> {
    return AccessLogRepository.listWorkspacePage(this.pool, params)
  }

  reconstructDeliveredEvents(params: ReconstructDeliveredParams): Promise<DeliveredEvent[]> {
    return AccessLogRepository.reconstructDeliveredEvents(this.pool, params)
  }
}
