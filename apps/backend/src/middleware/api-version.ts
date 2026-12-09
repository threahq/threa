import type { NextFunction, Request, Response } from "express"
import { THREA_VERSION_HEADER } from "@threahq/types"
import { apiVersions, type ApiVersion, type OperationId } from "../features/public-api"
import { publicApiVersionRequests } from "../lib/observability/metrics"

declare global {
  namespace Express {
    interface Request {
      apiVersion?: ApiVersion
    }
  }
}

export interface ApiVersionLog {
  apiVersion: string
  versionSource: "header" | "key"
  keyId: string | null
  operationId: OperationId
}

export function createApiVersionGate(operationId: OperationId) {
  return function apiVersionGate(req: Request, res: Response, next: NextFunction): void {
    const header = req.header(THREA_VERSION_HEADER)
    const pinned = req.userApiKey?.apiVersion ?? req.botApiKey?.apiVersion ?? apiVersions.CURRENT_API_VERSION

    const log: ApiVersionLog = {
      apiVersion: header ?? pinned,
      versionSource: header ? "header" : "key",
      keyId: req.userApiKey?.id ?? req.botApiKey?.id ?? null,
      operationId,
    }
    res.locals.apiVersionLog = log

    const version = header ? apiVersions.parseApiVersion(header) : pinned

    req.apiVersion = version
    res.setHeader(THREA_VERSION_HEADER, version)
    publicApiVersionRequests.inc({ version, source: log.versionSource })

    const pending = apiVersions.changesAfter(version).filter((c) => c.operations.has(operationId))
    if (pending.length === 0) return next()

    for (const change of pending) {
      if (change.upgradeRequest) req.body = change.upgradeRequest(req.body, { operationId })
    }

    const json = res.json.bind(res)
    res.json = (payload: unknown) => {
      let out = payload
      for (let i = pending.length - 1; i >= 0; i--) {
        const change = pending[i]
        if (change.downgradeResponse) out = change.downgradeResponse(out, { operationId })
      }
      return json(out)
    }
    next()
  }
}
