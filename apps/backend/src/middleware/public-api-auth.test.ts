import { describe, expect, test } from "bun:test"
import type { NextFunction, Request, Response } from "express"
import { createPublicApiAuthMiddleware, requireApiKeyScope, requireSandboxOperation } from "./public-api-auth"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { CURRENT_API_VERSION } from "../features/public-api"

const ownerUser = { id: "user_1", workspaceId: "ws_1", workosUserId: "wos_1", name: "Test User" }

function createReq(overrides: Partial<Request> = {}): Request {
  return {
    headers: {},
    params: {},
    ...overrides,
  } as Request
}

interface CapturedError {
  message: string
  status: number
  code?: string
}

function runMiddleware(middleware: any, req: Request): Promise<{ nextCalled: boolean; error: CapturedError | null }> {
  return new Promise((resolve) => {
    let nextCalled = false
    let error: CapturedError | null = null

    const next: NextFunction = (err?: any) => {
      nextCalled = true
      if (err) {
        error = { message: err.message, status: err.status, code: err.code }
      }
      resolve({ nextCalled, error })
    }

    const res = {} as Response
    const result = middleware(req, res, next)
    if (result && typeof result.then === "function") {
      result.then(() => {
        if (!nextCalled) resolve({ nextCalled, error })
      })
    }
  })
}

describe("createPublicApiAuthMiddleware", () => {
  function createMiddleware(
    overrides: {
      userApiKeyService?: any
      botApiKeyService?: any
      sandboxSessionTokenService?: any
      ownerPermissions?: string[] | null
    } = {}
  ) {
    const { ownerPermissions, ...rest } = overrides
    const permissions = ownerPermissions ?? ["messages:read", "members:write", "workspace:admin"]
    return createPublicApiAuthMiddleware({
      userApiKeyService: { validateKey: async () => null } as any,
      botApiKeyService: { validateKey: async () => null } as any,
      sandboxSessionTokenService: { validate: async () => null } as any,
      workspaceAuthzService: {
        resolveUserMembership: async () =>
          ownerPermissions === null ? { status: "inactive" } : { status: "active", user: ownerUser, permissions },
      } as any,
      browserSession: [],
      ...rest,
    })
  }

  test("should return 401 for missing Authorization header", async () => {
    const middleware = createMiddleware()
    const req = createReq({ params: { workspaceId: "ws_1" } })
    const { error } = await runMiddleware(middleware, req)

    expect(error).not.toBeNull()
    expect(error!.status).toBe(401)
  })

  test("should authenticate valid user-scoped key", async () => {
    const middleware = createMiddleware({
      userApiKeyService: {
        validateKey: async (token: string) =>
          token === "threa_uk_testkey123"
            ? { id: "uak_1", workspaceId: "ws_1", userId: "user_1", name: "My Key", scopes: new Set(["messages:read"]) }
            : null,
      },
    })

    const req = createReq({
      headers: { authorization: "Bearer threa_uk_testkey123" } as any,
      params: { workspaceId: "ws_1" },
    })
    const { nextCalled, error } = await runMiddleware(middleware, req)

    expect(nextCalled).toBe(true)
    expect(error).toBeNull()
    expect(req.userApiKey).toBeDefined()
    expect(req.userApiKey!.id).toBe("uak_1")
    expect(req.userApiKey!.scopes.has("messages:read")).toBe(true)
    expect(req.workspaceId).toBe("ws_1")
  })

  test("clamps user-key scopes against the workspace_user_permissions mirror", async () => {
    const middleware = createMiddleware({
      userApiKeyService: {
        validateKey: async () => ({
          id: "uak_1",
          workspaceId: "ws_1",
          userId: "user_1",
          name: "My Key",
          scopes: new Set(["messages:read", "members:write"]),
        }),
      },
      ownerPermissions: ["messages:read"],
    })

    const req = createReq({
      headers: { authorization: "Bearer threa_uk_testkey123" } as any,
      params: { workspaceId: "ws_1" },
    })
    await runMiddleware(middleware, req)

    expect(req.userApiKey).toBeDefined()
    expect(req.userApiKey!.scopes.has("messages:read")).toBe(true)
    expect(req.userApiKey!.scopes.has("members:write")).toBe(false)
  })

  test("rejects user-key with 401 OWNER_INACTIVE when the owner is not an active member", async () => {
    const middleware = createMiddleware({
      userApiKeyService: {
        validateKey: async () => ({
          id: "uak_1",
          workspaceId: "ws_1",
          userId: "user_1",
          name: "My Key",
          scopes: new Set(["messages:read"]),
        }),
      },
      ownerPermissions: null,
    })

    const req = createReq({
      headers: { authorization: "Bearer threa_uk_testkey123" } as any,
      params: { workspaceId: "ws_1" },
    })
    const { error } = await runMiddleware(middleware, req)

    expect(error).not.toBeNull()
    expect(error!.status).toBe(401)
    expect(error!.code).toBe("OWNER_INACTIVE")
  })

  test("should return 403 for user key from wrong workspace", async () => {
    const middleware = createMiddleware({
      userApiKeyService: {
        validateKey: async () => ({
          id: "uak_1",
          workspaceId: "ws_other",
          userId: "user_1",
          name: "My Key",
          scopes: new Set(["messages:read"]),
        }),
      },
    })

    const req = createReq({
      headers: { authorization: "Bearer threa_uk_testkey123" } as any,
      params: { workspaceId: "ws_1" },
    })
    const { error } = await runMiddleware(middleware, req)

    expect(error).not.toBeNull()
    expect(error!.status).toBe(403)
  })

  test("should authenticate valid bot-scoped key", async () => {
    const middleware = createMiddleware({
      botApiKeyService: {
        validateKey: async (token: string) =>
          token === "threa_bk_testkey123"
            ? {
                id: "bak_1",
                workspaceId: "ws_1",
                botId: "bot_1",
                createdByKeyId: null,
                name: "Bot Key",
                scopes: new Set(["messages:write"]),
              }
            : null,
      },
    })

    const req = createReq({
      headers: { authorization: "Bearer threa_bk_testkey123" } as any,
      params: { workspaceId: "ws_1" },
    })
    const { nextCalled, error } = await runMiddleware(middleware, req)

    expect(nextCalled).toBe(true)
    expect(error).toBeNull()
    expect(req.botApiKey).toBeDefined()
    expect(req.botApiKey!.botId).toBe("bot_1")
    expect(req.workspaceId).toBe("ws_1")
  })
})

describe("sandbox tokens", () => {
  const session = {
    id: "sst_1",
    workspaceId: "ws_1",
    invokingUserId: "user_1",
    personaId: "persona_1",
    sessionId: "session_1",
    streamId: "stream_1",
    capturedStreamIds: ["stream_1"],
    expiresAt: new Date(Date.now() + 60_000),
  }

  function sandboxMiddleware(membership: string[] | "inactive" | "unclaimed") {
    return createPublicApiAuthMiddleware({
      userApiKeyService: { validateKey: async () => null } as any,
      botApiKeyService: { validateKey: async () => null } as any,
      sandboxSessionTokenService: {
        validate: async (token: string) => (token === "threa_sk_live" ? session : null),
      } as any,
      workspaceAuthzService: {
        resolveUserMembership: async () =>
          typeof membership === "string"
            ? { status: membership }
            : { status: "active", user: ownerUser, permissions: membership },
      } as any,
      browserSession: [],
    })
  }

  function sandboxReq(token: string, workspaceId = "ws_1") {
    return createReq({ headers: { authorization: `Bearer ${token}` } as any, params: { workspaceId } })
  }

  test("should set the sandbox session and never a user", async () => {
    const req = sandboxReq("threa_sk_live")
    const { error } = await runMiddleware(sandboxMiddleware(["messages:read"]), req)

    expect({ error, sandboxSession: req.sandboxSession, user: req.user, userApiKey: req.userApiKey }).toEqual({
      error: null,
      sandboxSession: { ...session, scopes: new Set(["messages:read"]) },
      user: undefined,
      userApiKey: undefined,
    })
  })

  test("should reject an unknown token, another workspace, an inactive invoker, and an unclaimed one", async () => {
    const results = await Promise.all([
      runMiddleware(sandboxMiddleware(["messages:read"]), sandboxReq("threa_sk_revoked")),
      runMiddleware(sandboxMiddleware(["messages:read"]), sandboxReq("threa_sk_live", "ws_2")),
      runMiddleware(sandboxMiddleware("inactive"), sandboxReq("threa_sk_live")),
      runMiddleware(sandboxMiddleware("unclaimed"), sandboxReq("threa_sk_live")),
    ])

    expect(results.map((r) => ({ status: r.error?.status, code: r.error?.code }))).toEqual([
      { status: 401, code: "UNAUTHORIZED" },
      { status: 403, code: "FORBIDDEN" },
      { status: 401, code: "OWNER_INACTIVE" },
      { status: 401, code: "OWNER_INACTIVE" },
    ])
  })

  test("should 404 operations outside the sandbox allowlist and pass everything else through", () => {
    const outcomes = (
      [
        ["sendMessage", true],
        ["getAttachmentDownloadUrl", true],
        ["listStreams", true],
        ["sendMessage", false],
      ] as const
    ).map(([operationId, sandboxed]) => {
      const req = createReq()
      if (sandboxed) req.sandboxSession = { ...session, scopes: new Set() }
      let outcome: unknown = "unset"
      requireSandboxOperation(operationId)(req, {} as Response, (err?: any) => {
        outcome = err ? err.status : "next"
      })
      return outcome
    })

    expect(outcomes).toEqual([404, 404, "next", "next"])
  })

  test("should hold a sandbox session to the invoker's current permissions", () => {
    const outcomes = [WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH, WORKSPACE_PERMISSION_SCOPES.ATTACHMENTS_WRITE].map(
      (scope) => {
        const req = createReq()
        req.sandboxSession = { ...session, scopes: new Set([WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH]) }
        let outcome: unknown = "unset"
        requireApiKeyScope(scope)(req, { setHeader: () => undefined } as unknown as Response, (err?: any) => {
          outcome = err ? err.status : "next"
        })
        return outcome
      }
    )

    expect(outcomes).toEqual(["next", 403])
  })
})

describe("requireApiKeyScope", () => {
  test("should pass when user key has required scope", () => {
    const middleware = requireApiKeyScope(WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH)
    const req = createReq()
    req.userApiKey = {
      id: "uak_1",
      workspaceId: "ws_1",
      userId: "user_1",
      name: "Test",
      scopes: new Set(["messages:search"]),
      apiVersion: CURRENT_API_VERSION,
      expiresAt: null,
    }

    let nextCalled = false
    let error: any = null
    const next: NextFunction = (err?: any) => {
      nextCalled = true
      error = err
    }
    middleware(req, {} as Response, next)

    expect(nextCalled).toBe(true)
    expect(error).toBeUndefined()
  })

  test("should answer a missing scope with 404 before 2026-12-14 and 403 INSUFFICIENT_SCOPE from it", () => {
    const outcomes = (["2026-12-06", "2026-12-14"] as const).map((apiVersion) => {
      const req = createReq()
      req.apiVersion = apiVersion
      req.userApiKey = {
        id: "uak_1",
        workspaceId: "ws_1",
        userId: "user_1",
        name: "Test",
        scopes: new Set(["streams:read"]),
        apiVersion,
        expiresAt: null,
      }
      const headers: Record<string, string> = {}
      const res = { setHeader: (name: string, value: string) => (headers[name] = value) } as unknown as Response
      let error: any = null
      requireApiKeyScope(WORKSPACE_PERMISSION_SCOPES.MESSAGES_SEARCH, WORKSPACE_PERMISSION_SCOPES.STREAMS_READ)(
        req,
        res,
        (err?: any) => {
          error = err
        }
      )
      return { status: error.status, code: error.code, details: error.details, headers }
    })

    expect(outcomes).toEqual([
      { status: 404, code: "NOT_FOUND", details: undefined, headers: {} },
      {
        status: 403,
        code: "INSUFFICIENT_SCOPE",
        details: { requiredScopes: ["messages:search", "streams:read"] },
        headers: { "WWW-Authenticate": 'Bearer error="insufficient_scope", scope="messages:search streams:read"' },
      },
    ])
  })
})
