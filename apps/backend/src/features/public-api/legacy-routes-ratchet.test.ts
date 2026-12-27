import { describe, expect, it } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import legacyRoutesSnapshot from "./legacy-routes.json"

const LEGACY_ROUTES: readonly string[] = legacyRoutesSnapshot

const PUSH = "web push needs a browser service worker"
const CALLS = "call media transport runs in the browser"
const E2EE = "E2EE keys are generated and wrapped on the user's device"
const HUMAN_APPROVAL = "human approval must stay in the browser"
const DRAFTS = "composer drafts are per-browser editor state"

const BROWSER_ONLY: Record<string, string> = {
  "GET /api/workspaces/:workspaceId/push/vapid-key": PUSH,
  "POST /api/workspaces/:workspaceId/push/subscribe": PUSH,
  "POST /api/workspaces/:workspaceId/push/unsubscribe": PUSH,
  "POST /api/workspaces/:workspaceId/push/test": PUSH,
  "GET /api/workspaces/:workspaceId/push/test/:testId": PUSH,
  "POST /api/workspaces/:workspaceId/push/receipts": PUSH,
  "POST /api/workspaces/:workspaceId/calls": CALLS,
  "POST /api/workspaces/:workspaceId/calls/invitations/:invitationId/decline": CALLS,
  "POST /api/workspaces/:workspaceId/calls/invitations/:invitationId/cancel": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/leave": CALLS,
  "GET /api/workspaces/:workspaceId/calls/:callId": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/transport-transfers": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/transport-transfers/ready": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/transport-transfers/switched": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/transport-transfers/restored": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/turn-credentials": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/cf/session": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/cf/renegotiate": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/cf/tracks/publish": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/cf/tracks/pull": CALLS,
  "POST /api/workspaces/:workspaceId/calls/:callId/endpoints/:endpointId/cf/tracks/close": CALLS,
  "GET /api/workspaces/:workspaceId/users/me/e2e-key": E2EE,
  "POST /api/workspaces/:workspaceId/users/me/e2e-key": E2EE,
  "DELETE /api/workspaces/:workspaceId/users/me/e2e-key": E2EE,
  "POST /api/workspaces/:workspaceId/users/me/e2e-key/slots": E2EE,
  "DELETE /api/workspaces/:workspaceId/users/me/e2e-key/slots/:slotId": E2EE,
  "GET /api/workspaces/:workspaceId/streams/:streamId/e2e/key-wraps": E2EE,
  "POST /api/workspaces/:workspaceId/streams/:streamId/e2e/key-wraps": E2EE,
  "POST /api/workspaces/:workspaceId/streams/:streamId/e2e/key-generations": E2EE,
  "POST /api/workspaces/:workspaceId/decisions/:id/resolve": HUMAN_APPROVAL,
  "POST /api/workspaces/:workspaceId/bot-access-requests/:id/approve": HUMAN_APPROVAL,
  "POST /api/workspaces/:workspaceId/bot-access-requests/:id/deny": HUMAN_APPROVAL,
  "GET /api/workspaces/:workspaceId/drafts": DRAFTS,
  "PUT /api/workspaces/:workspaceId/drafts/:id": DRAFTS,
  "POST /api/workspaces/:workspaceId/drafts/:id/resolve": DRAFTS,
  "DELETE /api/workspaces/:workspaceId/drafts/:id": DRAFTS,
}

function legacyRoutes(): string[] {
  const source = readFileSync(join(import.meta.dir, "../../routes.ts"), "utf8")
  const pattern = /\.(get|post|put|patch|delete)\(\s*"(\/api\/workspaces\/:workspaceId[^"]*)"/g
  return [...source.matchAll(pattern)].map(([, method, path]) => `${method!.toUpperCase()} ${path}`)
}

describe("legacy cookie route ratchet", () => {
  const routes = legacyRoutes()

  it("every BROWSER_ONLY entry names a registered route", () => {
    const registered = new Set(routes)
    expect(Object.keys(BROWSER_ONLY).filter((route) => !registered.has(route))).toEqual([])
  })

  it("adds no cookie-only routes", () => {
    const known = new Set(LEGACY_ROUTES)
    const added = routes.filter((route) => !known.has(route) && !(route in BROWSER_ONLY))
    if (added.length > 0) {
      throw new Error(
        `New cookie-only route(s):\n${added.join("\n")}\n` +
          `Add a public API v1 operation instead (features/public-api/routes.ts), or a BROWSER_ONLY entry with a reason.`
      )
    }
  })

  it("lists only routes that still exist", () => {
    const registered = new Set(routes)
    const removed = LEGACY_ROUTES.filter((route) => !registered.has(route))
    if (removed.length > 0) {
      throw new Error(`Cookie-only route(s) removed; delete them from legacy-routes.json:\n${removed.join("\n")}`)
    }
  })
})
