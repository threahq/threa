import { describe, expect, test } from "bun:test"
import type { Request, Response } from "express"
import { buildProviderCallbackRedirectUrl, createWorkspaceIntegrationHandlers } from "./handlers"
import type { WorkspaceIntegrationService } from "./service"

interface CapturedResponse {
  statusCode: number | null
  body: unknown
  sent: boolean
}

function fakeRes(): { res: Response; captured: CapturedResponse } {
  const captured: CapturedResponse = { statusCode: null, body: undefined, sent: false }
  const res = {
    json(body: unknown) {
      captured.body = body
      return this
    },
    status(code: number) {
      captured.statusCode = code
      return this
    },
    send() {
      captured.sent = true
      return this
    },
  } as unknown as Response
  return { res, captured }
}

function makeHandlers(service: Partial<WorkspaceIntegrationService>) {
  return createWorkspaceIntegrationHandlers({
    workspaceIntegrationService: service as WorkspaceIntegrationService,
    allowedFrontendOrigins: [],
  })
}

describe("github integration handlers", () => {
  test("disconnectGithub validates integrationId param and delegates to the per-install service", async () => {
    let received: { workspaceId?: string; integrationId?: string } = {}
    const handlers = makeHandlers({
      disconnectGithubInstallation: async (workspaceId: string, integrationId: string) => {
        received = { workspaceId, integrationId }
      },
    })
    const { res, captured } = fakeRes()
    await handlers.disconnectGithub(
      { workspaceId: "ws_1", params: { integrationId: "wsi_9" } } as unknown as Request,
      res
    )
    expect(received).toEqual({ workspaceId: "ws_1", integrationId: "wsi_9" })
    expect(captured.statusCode).toBe(204)
    expect(captured.sent).toBe(true)
  })

  test("syncGithub re-lists installations after syncing the addressed one", async () => {
    const calls: string[] = []
    const integrations = [{ id: "wsi_1" }]
    const handlers = makeHandlers({
      isGitHubEnabled: () => true,
      syncGithubRepositories: async (_ws: string, integrationId: string) => {
        calls.push(`sync:${integrationId}`)
        return {} as never
      },
      listGithubInstallations: async () => {
        calls.push("list")
        return integrations as never
      },
    })
    const { res, captured } = fakeRes()
    await handlers.syncGithub({ workspaceId: "ws_1", params: { integrationId: "wsi_1" } } as unknown as Request, res)
    expect(calls).toEqual(["sync:wsi_1", "list"])
    expect(captured.body).toEqual({ configured: true, integrations })
  })
})

describe("buildProviderCallbackRedirectUrl", () => {
  const allowedOrigins = ["http://localhost:3000", "https://app.threa.io"]

  test("returns an absolute frontend URL when the forwarded origin is allowlisted", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "localhost:3000",
          "x-forwarded-proto": "http",
        },
        protocol: "http",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("http://localhost:3000/w/ws_123?settings=integrations")
  })

  test("falls back to a relative path when the forwarded origin is not in the allowlist", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "evil.example",
          "x-forwarded-proto": "https",
        },
        protocol: "https",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("/w/ws_123?settings=integrations")
  })

  test("falls back to a relative path when the forwarded host is malformed", () => {
    const url = buildProviderCallbackRedirectUrl(
      {
        headers: {
          "x-forwarded-host": "not a valid host",
          "x-forwarded-proto": "https",
        },
        protocol: "https",
      } as any,
      "ws_123",
      allowedOrigins
    )

    expect(url).toBe("/w/ws_123?settings=integrations")
  })
})
