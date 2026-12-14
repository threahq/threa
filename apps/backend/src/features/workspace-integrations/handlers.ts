import { z } from "zod"
import type { Request, Response } from "express"
import { WorkspaceIntegrationService } from "./service"
import { validateRequest } from "@threahq/backend-common"

const githubCallbackSchema = z.object({
  installation_id: z.string().min(1, "installation_id is required"),
  state: z.string().min(1, "state is required"),
  code: z.string().min(1).optional(),
})

const linearCallbackSchema = z.object({
  code: z.string().min(1, "code is required"),
  state: z.string().min(1, "state is required"),
})

interface Dependencies {
  workspaceIntegrationService: WorkspaceIntegrationService
  allowedFrontendOrigins: string[]
}

export function buildProviderCallbackRedirectUrl(
  req: Pick<Request, "headers" | "protocol">,
  workspaceId: string,
  allowedFrontendOrigins: string[]
): string {
  const path = `/w/${workspaceId}?settings=integrations`
  const forwardedHost = getFirstHeaderValue(req.headers["x-forwarded-host"])
  if (!forwardedHost) {
    return path
  }

  const forwardedProto = getFirstHeaderValue(req.headers["x-forwarded-proto"]) ?? req.protocol
  const forwardedPort = getFirstHeaderValue(req.headers["x-forwarded-port"])
  const origin = buildForwardedOrigin(forwardedProto, forwardedHost, forwardedPort)
  if (!origin || !allowedFrontendOrigins.includes(origin)) {
    return path
  }
  return `${origin}${path}`
}

export function createWorkspaceIntegrationHandlers({
  workspaceIntegrationService,
  allowedFrontendOrigins,
}: Dependencies) {
  return {
    async githubCallback(req: Request, res: Response) {
      const query = validateRequest(githubCallbackSchema, req.query)

      const workosUserId = req.workosUserId!
      const { workspaceId } = await workspaceIntegrationService.handleGithubCallback({
        state: query.state,
        installationId: query.installation_id,
        code: query.code,
        workosUserId,
      })

      res.redirect(buildProviderCallbackRedirectUrl(req, workspaceId, allowedFrontendOrigins))
    },

    async linearCallback(req: Request, res: Response) {
      const query = validateRequest(linearCallbackSchema, req.query)

      const workosUserId = req.workosUserId!
      const { workspaceId } = await workspaceIntegrationService.handleLinearCallback({
        state: query.state,
        code: query.code,
        workosUserId,
      })

      res.redirect(buildProviderCallbackRedirectUrl(req, workspaceId, allowedFrontendOrigins))
    },
  }
}

function getFirstHeaderValue(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value
  if (typeof raw !== "string") return null

  const first = raw
    .split(",")
    .map((part) => part.trim())
    .find(Boolean)

  return first ?? null
}

function buildForwardedOrigin(proto: string, host: string, port: string | null): string | null {
  try {
    const url = new URL(`${proto}://${host}`)
    if (port) {
      url.port = isDefaultPort(proto, port) ? "" : port
    }
    return url.origin
  } catch {
    return null
  }
}

function isDefaultPort(proto: string, port: string): boolean {
  return (proto === "http" && port === "80") || (proto === "https" && port === "443")
}
