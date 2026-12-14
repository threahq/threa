import type { Express, Request, RequestHandler, Response } from "express"
import type { AccessLogService } from "./service"
import type { AccessKind, AccessLogOperation, AccessOutcome, ActorType } from "./operations"
import { capSubjects, readAuditDenials, readAuditSubjects, type AuditSubjectRef } from "./subjects"

export type AuditAnnotation = { operation: AccessLogOperation; kind: AccessKind } | { kind: "none"; reason: string }

interface AnnotatedHandler extends RequestHandler {
  auditAnnotation?: AuditAnnotation
}

export interface AuditFactory {
  (operation: AccessLogOperation, kind: AccessKind): RequestHandler
  none(reason: string): RequestHandler
  boundary: RequestHandler
}

interface Identity {
  actorType: ActorType
  actorId: string
  authRef: string | null
  onBehalfOfUserId?: string
  detail?: Record<string, unknown>
}

function resolveIdentity(req: Request): Identity | null {
  if (req.incomingWebhook) {
    return {
      actorType: "bot",
      actorId: req.incomingWebhook.botId,
      authRef: req.incomingWebhook.id,
      onBehalfOfUserId: req.incomingWebhook.botOwnerUserId ?? undefined,
    }
  }
  if (req.botApiKey) {
    return {
      actorType: "bot",
      actorId: req.botApiKey.botId,
      authRef: req.botApiKey.id,
      onBehalfOfUserId: req.botApiKey.botOwnerUserId ?? undefined,
    }
  }
  if (req.sandboxSession) {
    return {
      actorType: "persona",
      actorId: req.sandboxSession.personaId,
      authRef: req.sandboxSession.id,
      onBehalfOfUserId: req.sandboxSession.invokingUserId,
      detail: { sessionId: req.sandboxSession.sessionId },
    }
  }
  if (req.bridgeCaller) {
    return { actorType: "system", actorId: req.bridgeCaller.workspaceId, authRef: req.bridgeCaller.connectionId }
  }
  if (req.userApiKey) {
    return { actorType: "user", actorId: req.userApiKey.userId, authRef: req.userApiKey.id }
  }
  if (req.user) {
    return { actorType: "user", actorId: req.user.id, authRef: null }
  }
  if (req.authUser) {
    return { actorType: "user", actorId: req.authUser.id, authRef: null }
  }
  return null
}

function outcomeFromStatus(status: number): AccessOutcome {
  if (status >= 500) return "error"
  if (status >= 400) return "denied"
  return "success"
}

function buildDetail(
  aborted: boolean,
  outcome: AccessOutcome,
  status: number,
  identity: Identity | null
): Record<string, unknown> | null {
  const detail: Record<string, unknown> = { ...identity?.detail }
  if (aborted) detail.aborted = true
  if (outcome !== "success") detail.status = status
  return Object.keys(detail).length > 0 ? detail : null
}

function onResponseDone(req: Request, res: Response, cb: (aborted: boolean) => void): void {
  let fired = false
  const fire = (aborted: boolean) => {
    if (fired) return
    fired = true
    cb(aborted)
  }
  res.on("finish", () => fire(false))
  res.on("close", () => fire(!res.writableFinished))
  req.on("close", () => {
    if (req.socket.destroyed) fire(!res.writableFinished)
  })
}

export function createAuditMiddleware(accessLogService: AccessLogService): AuditFactory {
  const audit = ((operation: AccessLogOperation, kind: AccessKind): RequestHandler => {
    const handler: AnnotatedHandler = (req, res, next) => {
      res.locals.auditHandled = true
      const routeWorkspaceId = req.params.workspaceId ?? null
      const routeParamRefs = Object.entries(req.params)
        .filter(([name]) => name !== "workspaceId" && name !== "secret")
        .map(([, value]) => ({ type: "param", id: value }))
      onResponseDone(req, res, (aborted) => {
        const identity = resolveIdentity(req)
        const record = (outcome: AccessOutcome, status: number, subjects: AuditSubjectRef[] | null) =>
          accessLogService.record({
            workspaceId: req.workspaceId ?? routeWorkspaceId,
            actorType: identity?.actorType ?? "user",
            actorId: identity?.actorId ?? "unknown",
            authRef: identity?.authRef ?? null,
            onBehalfOfUserId: identity?.onBehalfOfUserId ?? null,
            operation,
            accessKind: kind,
            outcome,
            subjects,
            detail: buildDetail(aborted, outcome, status, identity),
            ip: req.ip ?? null,
            userAgent: req.headers["user-agent"] ?? null,
            requestId: (req as Request & { id?: string }).id ?? null,
          })

        const outcome = aborted && !res.headersSent ? "error" : outcomeFromStatus(res.statusCode)
        const skipped = res.locals.auditSkip === true && outcomeFromStatus(res.statusCode) === "success" && !aborted
        if (!skipped && (identity || outcome === "denied")) {
          record(
            outcome,
            res.statusCode,
            readAuditSubjects(res) ??
              (outcome === "denied" && routeParamRefs.length > 0 ? capSubjects(routeParamRefs) : null)
          )
        }

        const deniedByStatus = new Map<number, AuditSubjectRef[]>()
        for (const { status, subject } of readAuditDenials(res)) {
          deniedByStatus.set(status, [...(deniedByStatus.get(status) ?? []), subject])
        }
        for (const [status, subjects] of deniedByStatus) record("denied", status, subjects)
      })
      next()
    }
    handler.auditAnnotation = { operation, kind }
    return handler
  }) as AuditFactory

  audit.none = (reason: string): RequestHandler => {
    const handler: AnnotatedHandler = (_req, res, next) => {
      res.locals.auditHandled = true
      next()
    }
    handler.auditAnnotation = { kind: "none", reason }
    return handler
  }

  audit.boundary = (req, res, next) => {
    const routeWorkspaceId = req.params.workspaceId ?? null
    onResponseDone(req, res, (aborted) => {
      if (res.locals.auditHandled) return
      const outcome = aborted && !res.headersSent ? "error" : outcomeFromStatus(res.statusCode)
      if (outcome !== "denied") return

      const identity = resolveIdentity(req)
      const workspaceId = req.workspaceId ?? routeWorkspaceId
      accessLogService.record({
        workspaceId,
        actorType: identity?.actorType ?? "user",
        actorId: identity?.actorId ?? "unknown",
        authRef: identity?.authRef ?? null,
        onBehalfOfUserId: identity?.onBehalfOfUserId ?? null,
        operation: "auth.boundary_denied",
        accessKind: req.method === "GET" ? "read" : "write",
        outcome,
        subjects: workspaceId ? [{ type: "workspace", id: workspaceId }] : null,
        detail: buildDetail(aborted, outcome, res.statusCode, identity),
        ip: req.ip ?? null,
        userAgent: req.headers["user-agent"] ?? null,
        requestId: (req as Request & { id?: string }).id ?? null,
      })
    })
    next()
  }

  return audit
}

interface RouteLayer {
  route?: {
    path: string
    methods: Record<string, boolean>
    stack: { handle?: AnnotatedHandler }[]
  }
}

export function assertAuditCoverage(app: Express): void {
  const router = (app as unknown as { router?: { stack: RouteLayer[] } }).router
  if (!router) throw new Error("assertAuditCoverage: Express router stack not found (app.router missing)")

  const missing: string[] = []
  for (const layer of router.stack) {
    const route = layer.route
    if (!route) {
      const l = layer as unknown as { name?: string }
      if (l.name === "router") {
        missing.push("(mounted sub-router — guard cannot see its routes; extend assertAuditCoverage to recurse)")
      }
      continue
    }
    if (!route.path.startsWith("/api")) continue
    const annotated = route.stack.some((s) => s.handle?.auditAnnotation != null)
    if (annotated) continue
    const methods = Object.keys(route.methods)
      .filter((m) => route.methods[m])
      .map((m) => m.toUpperCase())
      .join(",")
    missing.push(`${methods || "?"} ${route.path}`)
  }

  if (missing.length > 0) {
    throw new Error(
      `access-log coverage: ${missing.length} /api route(s) missing an audit annotation:\n  ${missing.join("\n  ")}`
    )
  }
}
