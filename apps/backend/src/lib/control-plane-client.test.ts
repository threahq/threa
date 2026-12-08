import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test"
import { ControlPlaneClient } from "./control-plane-client"

const originalFetch = globalThis.fetch

function makeResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Content-Type": "application/json" } })
}

describe("ControlPlaneClient error translation", () => {
  let client: ControlPlaneClient

  beforeEach(() => {
    client = new ControlPlaneClient("https://cp.test", "secret")
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    mock.restore()
  })

  test("changeWorkspaceMemberRole forwards CP status + code as HttpError", async () => {
    globalThis.fetch = mock(async () =>
      makeResponse(409, JSON.stringify({ error: "Workspaces must keep at least one owner.", code: "LAST_OWNER" }))
    ) as unknown as typeof fetch

    await expect(
      client.changeWorkspaceMemberRole({
        workspaceId: "ws_1",
        targetUserId: "workos_target",
        actorWorkosUserId: "workos_caller",
        roleSlug: "member",
      })
    ).rejects.toMatchObject({
      name: "HttpError",
      status: 409,
      code: "LAST_OWNER",
      message: "Workspaces must keep at least one owner.",
    })
  })

  test.each([
    {
      cp: { status: 409, body: { error: "Invite expired", code: "STREAM_CONNECTION_EXPIRED" } },
      expected: { status: 409, code: "STREAM_CONNECTION_EXPIRED", message: "Invite expired" },
    },
    {
      cp: { status: 401, body: { error: "Invalid or missing internal API key", code: "UNAUTHORIZED" } },
      expected: { status: 502, code: "CONTROL_PLANE_REJECTED", message: "Failed to accept share link" },
    },
    {
      cp: { status: 404, body: { error: "Not found" } },
      expected: { status: 502, code: "CONTROL_PLANE_REJECTED", message: "Failed to accept share link" },
    },
    {
      cp: { status: 503, body: { error: "Service unavailable" } },
      expected: { status: 502, code: "CONTROL_PLANE_UNAVAILABLE", message: "Failed to accept share link" },
    },
  ])("should forward only invite outcomes from a failed share-link call (CP $cp.status)", async ({ cp, expected }) => {
    globalThis.fetch = mock(async () => makeResponse(cp.status, JSON.stringify(cp.body))) as unknown as typeof fetch

    await expect(
      client.acceptStreamConnection({
        token: "tok",
        partnerWorkspaceId: "ws_1",
        visibility: "private",
        acceptedBy: "usr_1",
      })
    ).rejects.toMatchObject({ name: "HttpError", ...expected })
  })
})

describe("ControlPlaneClient.getWorkspaceMembership", () => {
  let client: ControlPlaneClient

  beforeEach(() => {
    client = new ControlPlaneClient("https://cp.test", "secret")
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    mock.restore()
  })

  test("returns the member flag from the control plane", async () => {
    globalThis.fetch = mock(async () => makeResponse(200, JSON.stringify({ member: true }))) as unknown as typeof fetch

    await expect(
      client.getWorkspaceMembership({ workspaceId: "ws_1", workosUserId: "workos_user_1" })
    ).resolves.toEqual({ member: true })
  })

  test("throws on a non-2xx response so callers fail closed", async () => {
    globalThis.fetch = mock(async () => makeResponse(503, "unavailable")) as unknown as typeof fetch

    await expect(client.getWorkspaceMembership({ workspaceId: "ws_1", workosUserId: "workos_user_1" })).rejects.toThrow(
      "Control-plane returned 503"
    )
  })
})
