import type { Request, Response, NextFunction } from "express"
import { redactHookSecret } from "@threahq/backend-common"
import { httpRequestsTotal, httpRequestDuration, httpActiveConnections } from "../lib/observability"

interface MetricsMiddlewareOptions {
  ignoredPaths: string[]
}

function getErrorType(statusCode: number): string {
  if (statusCode < 400) return "-"
  if (statusCode === 401) return "not_authenticated"
  if (statusCode === 403) return "forbidden"
  if (statusCode === 404) return "not_found"
  if (statusCode < 500) return "client_error"
  return "server_error"
}

function getNormalizedPath(req: Request): string {
  const basePath = req.route?.path || redactHookSecret(req.path)

  const queryKeys = Object.keys(req.query).sort()
  if (queryKeys.length > 0) {
    return `${basePath}?${queryKeys.join("&")}`
  }

  return basePath
}

function getWorkspaceId(req: Request): string {
  return (req.params?.workspaceId as string) || "-"
}

export function createMetricsMiddleware(options: MetricsMiddlewareOptions) {
  const ignoredPathSet = new Set(options.ignoredPaths)

  return function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
    if (ignoredPathSet.has(req.path)) {
      return next()
    }

    const startTime = process.hrtime.bigint()
    httpActiveConnections.inc()

    res.on("finish", () => {
      httpActiveConnections.dec()

      const durationNs = process.hrtime.bigint() - startTime
      const durationSeconds = Number(durationNs) / 1e9

      const normalizedPath = getNormalizedPath(req)
      const workspaceId = getWorkspaceId(req)
      const errorType = getErrorType(res.statusCode)

      const labels = {
        method: req.method,
        normalized_path: normalizedPath,
        status_code: res.statusCode.toString(),
        error_type: errorType,
        workspace_id: workspaceId,
      }

      httpRequestsTotal.inc(labels)
      httpRequestDuration.observe(labels, durationSeconds)
    })

    next()
  }
}
