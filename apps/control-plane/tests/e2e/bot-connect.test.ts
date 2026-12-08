import { describe, expect, test } from "bun:test"
import { TestClient, createWorkspace, loginAs } from "../client"

const GRANT = "urn:ietf:params:oauth:grant-type:device_code"

interface DeviceAuthorization {
  device_code: string
  user_code: string
  verification_uri: string
  verification_uri_complete: string
  expires_in: number
  interval: number
}

async function authorize(client: TestClient, body: Record<string, unknown> = {}): Promise<DeviceAuthorization> {
  const res = await client.post<DeviceAuthorization>("/api/oauth/device_authorization", {
    client_id: "threa-bot",
    ...body,
  })
  expect(res.status).toBe(200)
  return res.data
}

function token(client: TestClient, deviceCode: string, clientId = "threa-bot") {
  return client.post<Record<string, unknown>>("/api/oauth/token", {
    grant_type: GRANT,
    device_code: deviceCode,
    client_id: clientId,
  })
}

describe("OAuth device authorization grant (threa-bot connect)", () => {
  test("token is authorization_pending until a member approves, then issues the key, replayable for a minute", async () => {
    const device = new TestClient()
    const auth = await authorize(device, { name: "my-agent" })
    const pending = await token(device, auth.device_code)
    expect(pending.status).toBe(400)
    expect(pending.data).toEqual({ error: "authorization_pending" })

    const browser = new TestClient()
    await loginAs(browser, "connect-approver@example.com", "Approver")
    const workspace = await createWorkspace(browser, "Connect WS")
    const lookup = await browser.get<{ userCode: string; requestedName: string | null }>(
      `/api/bot-connect/lookup?code=${auth.user_code.toLowerCase()}`
    )
    expect(lookup.status).toBe(200)
    expect(lookup.data).toMatchObject({ userCode: auth.user_code, requestedName: "my-agent" })

    const approve = await browser.post("/api/bot-connect/approve", {
      code: auth.user_code,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      botId: "bot_01TEST",
      botSlug: "my-agent",
      scope: "bot-runtime:write bot-invocations:write",
      apiKey: "threa_bk_test_value",
    })
    expect(approve.status).toBe(200)

    // The grant is bound to the client id that asked for it.
    const otherClient = await token(device, auth.device_code, "someone-else")
    expect(otherClient.status).toBe(400)
    expect(otherClient.data).toEqual({ error: "invalid_grant" })

    const issued = await token(device, auth.device_code)
    expect(issued.status).toBe(200)
    expect(issued.headers.get("cache-control")).toBe("no-store")
    expect(issued.headers.get("pragma")).toBe("no-cache")
    expect(issued.data).toEqual({
      access_token: "threa_bk_test_value",
      token_type: "Bearer",
      scope: "bot-runtime:write bot-invocations:write",
      base_url: expect.any(String),
      workspace_id: workspace.id,
      workspace_name: workspace.name,
      bot_id: "bot_01TEST",
      bot_slug: "my-agent",
    })
    // A poll whose response was lost gets the same token back within the replay window.
    const replay = await token(device, auth.device_code)
    expect(replay.status).toBe(200)
    expect(replay.data).toEqual(issued.data)
    // Once approved the user code is spent for lookups; the same provisioning
    // may re-approve (a retry after a lost response), a different one may not.
    expect((await browser.get(`/api/bot-connect/lookup?code=${auth.user_code}`)).status).toBe(404)
    const sameAgain = await browser.post("/api/bot-connect/approve", {
      code: auth.user_code,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      botId: "bot_01TEST",
      botSlug: "my-agent",
      scope: "bot-runtime:write bot-invocations:write",
      apiKey: "threa_bk_test_value",
    })
    expect(sameAgain.status).toBe(200)
    const other = await browser.post("/api/bot-connect/approve", {
      code: auth.user_code,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
      botId: "bot_02OTHER",
      botSlug: "other",
      scope: "bot-runtime:write",
      apiKey: "threa_bk_other",
    })
    expect(other.status).toBe(404)
  })

  test("approval needs a session and membership of the named workspace", async () => {
    const auth = await authorize(new TestClient())
    const body = {
      code: auth.user_code,
      workspaceId: "ws_x",
      workspaceName: "x",
      botId: "bot_x",
      botSlug: "x",
      scope: "bot-runtime:write",
      apiKey: "threa_bk_x",
    }
    expect((await new TestClient().post("/api/bot-connect/approve", body)).status).toBe(401)

    const outsider = new TestClient()
    await loginAs(outsider, "connect-outsider@example.com", "Outsider")
    const owner = new TestClient()
    await loginAs(owner, "connect-owner@example.com", "Owner")
    const workspace = await createWorkspace(owner, "Owner WS")
    const forbidden = await outsider.post("/api/bot-connect/approve", {
      ...body,
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    })
    expect(forbidden.status).toBe(403)
    expect((await token(new TestClient(), auth.device_code)).data).toEqual({ error: "authorization_pending" })
  })

  test("deny turns into access_denied for the device", async () => {
    const device = new TestClient()
    const auth = await authorize(device)
    const browser = new TestClient()
    await loginAs(browser, "connect-denier@example.com", "Denier")
    expect((await browser.post("/api/bot-connect/deny", { code: auth.user_code })).status).toBe(200)
    expect((await token(device, auth.device_code)).data).toEqual({ error: "access_denied" })
    expect((await browser.post("/api/bot-connect/deny", { code: auth.user_code })).status).toBe(404)
  })
})
