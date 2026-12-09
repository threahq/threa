import { describe, expect, it } from "bun:test"
import express from "express"
import { connect, type AddressInfo } from "node:net"
import { assertAuditCoverage, createAuditMiddleware } from "./middleware"
import { setAuditSubjects } from "./subjects"
import type { AccessLogService } from "./service"

const noopService = { record() {} } as unknown as AccessLogService

function recordingService() {
  const rows: Record<string, unknown>[] = []
  const service = {
    record(row: Record<string, unknown>) {
      rows.push(row)
    },
  } as unknown as AccessLogService
  return { service, rows }
}

async function requestAndAwaitRow(app: express.Express, path: string, rows: unknown[], expected = 1): Promise<void> {
  const server = app.listen(0)
  try {
    const port = (server.address() as AddressInfo).port
    await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST" })
    const deadline = Date.now() + 2000
    while (rows.length < expected && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5))
    }
  } finally {
    server.close()
  }
  expect(rows.length).toBe(expected)
}

describe("audit() denied-row forensics", () => {
  it("records detail.status and route-param subject refs on a denial with no service subjects", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.post(
      "/api/workspaces/:workspaceId/scheduled/:id/send-now",
      audit("scheduled_messages.send_now", "write"),
      (_req, res) => void res.status(409).json({ error: "already sent" })
    )

    await requestAndAwaitRow(app, "/api/workspaces/ws_1/scheduled/sched_1/send-now", rows)

    expect(rows[0]).toMatchObject({
      operation: "scheduled_messages.send_now",
      outcome: "denied",
      workspaceId: "ws_1",
      detail: { status: 409 },
      subjects: [{ type: "param", id: "sched_1" }],
    })
  })
})

describe("audit() inbound-webhook denial", () => {
  it("should not record the secret route param when an inbound webhook request is denied", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.post(
      "/api/v1/workspaces/:workspaceId/hooks/:hookId/:secret",
      audit("webhooks.receive", "write"),
      (_req, res) => void res.status(401).json({ error: "bad secret" })
    )

    await requestAndAwaitRow(app, "/api/v1/workspaces/ws_1/hooks/hook_1/Zm9vYmFyLXNlY3JldA", rows)

    expect(rows[0]).toMatchObject({ outcome: "denied", subjects: [{ type: "param", id: "hook_1" }] })
  })
})

describe("audit() per-result denials inside a 2xx batch", () => {
  it("keeps the success row to delivered subjects and records one denied row per refused status", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.post(
      "/api/workspaces/:workspaceId/streams/preview-history",
      (req, _res, next) => {
        req.botApiKey = { id: "bk_1", botId: "bot_1" } as NonNullable<express.Request["botApiKey"]>
        next()
      },
      audit("streams.preview_history", "read"),
      (_req, res) => {
        setAuditSubjects(
          res,
          [{ type: "stream", id: "stream_ok", fromSeq: 2, toSeq: 10 }],
          [
            { status: 403, subject: { type: "stream", id: "stream_private" } },
            { status: 404, subject: { type: "stream", id: "stream_gone" } },
            { status: 403, subject: { type: "stream", id: "stream_private_2" } },
          ]
        )
        res.status(200).json({ ok: true })
      }
    )

    await requestAndAwaitRow(app, "/api/workspaces/ws_1/streams/preview-history", rows, 3)

    const shared = {
      workspaceId: "ws_1",
      actorType: "bot",
      actorId: "bot_1",
      authRef: "bk_1",
      operation: "streams.preview_history",
      accessKind: "read",
    }
    expect(rows).toMatchObject([
      {
        ...shared,
        outcome: "success",
        detail: null,
        subjects: [{ type: "stream", id: "stream_ok", fromSeq: 2, toSeq: 10 }],
      },
      {
        ...shared,
        outcome: "denied",
        detail: { status: 403 },
        subjects: [
          { type: "stream", id: "stream_private" },
          { type: "stream", id: "stream_private_2" },
        ],
      },
      { ...shared, outcome: "denied", detail: { status: 404 }, subjects: [{ type: "stream", id: "stream_gone" }] },
    ])
  })
})

describe("audit() sandbox rows", () => {
  it("names the persona, the user whose access it used, and the agent session", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.post(
      "/api/workspaces/:workspaceId/streams",
      (req, _res, next) => {
        req.sandboxSession = {
          id: "sst_1",
          personaId: "persona_1",
          invokingUserId: "usr_1",
          sessionId: "session_1",
        } as NonNullable<express.Request["sandboxSession"]>
        next()
      },
      audit("public_api.listStreams", "read"),
      (_req, res) => void res.status(200).json({ ok: true })
    )

    await requestAndAwaitRow(app, "/api/workspaces/ws_1/streams", rows)

    expect(rows[0]).toMatchObject({
      actorType: "persona",
      actorId: "persona_1",
      authRef: "sst_1",
      onBehalfOfUserId: "usr_1",
      detail: { sessionId: "session_1" },
    })
  })
})

describe("audit() handler-declared no-op skip", () => {
  it("ignores auditSkip on a denial — a handler cannot opt a denied request out", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.post("/api/workspaces/:workspaceId/claim", audit("public_api.claimBotInvocation", "read"), (_req, res) => {
      res.locals.auditSkip = true
      res.status(403).json({ error: "bad key" })
    })

    await requestAndAwaitRow(app, "/api/workspaces/ws_1/claim", rows)

    expect(rows[0]).toMatchObject({ outcome: "denied", detail: { status: 403 } })
  })
})

describe("assertAuditCoverage", () => {
  it("passes when every /api route carries an audit annotation", () => {
    const audit = createAuditMiddleware(noopService)
    const app = express()
    app.get("/api/thing", audit("streams.get", "read"), (_req, res) => res.end())
    app.post("/api/other", audit("streams.create", "write"), (_req, res) => res.end())
    app.get("/api/avatar/:file", audit.none("unauthenticated avatar serve"), (_req, res) => res.end())
    app.get("/readyz", (_req, res) => res.end())

    expect(() => assertAuditCoverage(app)).not.toThrow()
  })

  it("throws listing method+path for an unannotated /api route", () => {
    const audit = createAuditMiddleware(noopService)
    const app = express()
    app.get("/api/thing", audit("streams.get", "read"), (_req, res) => res.end())
    app.post("/api/unlogged", (_req, res) => res.end())

    expect(() => assertAuditCoverage(app)).toThrow(/POST \/api\/unlogged/)
  })
})

describe("audit() client abort", () => {
  it("should record exactly one aborted row when the client disconnects mid-response", async () => {
    const { service, rows } = recordingService()
    const audit = createAuditMiddleware(service)
    const app = express()
    app.get(
      "/api/workspaces/:workspaceId/export",
      (req, _res, next) => {
        req.user = { id: "usr_1" } as NonNullable<express.Request["user"]>
        next()
      },
      audit("streams.bootstrap", "read"),
      (_req, res) => {
        res.write("partial")
        setTimeout(() => res.end("rest"), 100)
      }
    )
    const server = app.listen(0)
    try {
      const port = (server.address() as AddressInfo).port
      await new Promise<void>((resolve, reject) => {
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(`GET /api/workspaces/ws_1/export HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`)
        })
        socket.once("data", () => {
          socket.destroy()
          resolve()
        })
        socket.once("error", reject)
      })
      await new Promise((r) => setTimeout(r, 300))
    } finally {
      server.closeAllConnections()
      server.close()
    }

    expect(rows.map((row) => ({ outcome: row.outcome, detail: row.detail }))).toEqual([
      { outcome: "success", detail: { aborted: true } },
    ])
  })
})
