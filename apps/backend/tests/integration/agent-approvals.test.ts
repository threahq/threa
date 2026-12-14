import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import type { Pool } from "pg"
import {
  THREA_APPROVAL_HEADER,
  THREA_CLIENT_HEADER,
  THREA_WEB_CLIENT,
  WORKSPACE_PERMISSION_SCOPES,
  WorkspaceIntegrationProviders,
  WorkspaceIntegrationStatuses,
} from "@threahq/types"
import {
  TestClient,
  createBot,
  createBotKey,
  createChannel,
  createUserKey,
  createWorkspace,
  getUserId,
  grantBotStream,
  listEvents,
  listStreams,
  loginAs,
} from "../client"
import { createTestServerPool } from "./setup"
import { DecisionService } from "../../src/features/decisions"
import { BotApiKeyService } from "../../src/features/public-api"
import { WorkspaceIntegrationRepository, WorkspaceIntegrationService } from "../../src/features/workspace-integrations"
import { workspaceIntegrationId } from "../../src/lib/id"

const runId = Math.random().toString(36).slice(2, 8)
let seedCount = 0

interface ApprovalRequired {
  code: string
  details: { approvalId: string; expiresAt: string }
}

interface ApprovalView {
  data: {
    id: string
    operationId: string
    status: string
    expiresAt: string | null
    note: string | null
    token?: string
  }
}

describe("agent approvals for dangerous public API calls", () => {
  let pool: Pool

  beforeAll(() => {
    pool = createTestServerPool()
  })

  afterAll(async () => {
    await pool.end()
  })

  async function seed() {
    seedCount += 1
    const client = new TestClient()
    const user = await loginAs(client, `approver-${seedCount}-${runId}@test.com`, `Approver ${seedCount}`)
    const workspace = await createWorkspace(client, `Approvals ${seedCount} ${runId}`)
    await pool.query(
      `INSERT INTO workspace_user_permissions (workspace_id, workos_user_id, role_slugs, status, last_event_at)
       VALUES ($1, $2, '{owner}', 'active', now()) ON CONFLICT DO NOTHING`,
      [workspace.id, user.id]
    )
    const userId = await getUserId(client, workspace.id, user.id)
    const integration = await WorkspaceIntegrationRepository.upsert(pool, {
      id: workspaceIntegrationId(),
      workspaceId: workspace.id,
      provider: WorkspaceIntegrationProviders.LINEAR,
      status: WorkspaceIntegrationStatuses.ACTIVE,
      credentials: {},
      metadata: { organizationName: "Acme" },
      installedBy: userId,
      installationId: `org_${seedCount}_${runId}`,
    })
    return {
      client,
      userId,
      workspaceId: workspace.id,
      integrationId: integration.id,
      laptopKey: await createAdminKey(client, workspace.id, "laptop"),
    }
  }

  async function createAdminKey(client: TestClient, workspaceId: string, name: string): Promise<string> {
    const key = await createUserKey(client, workspaceId, {
      name,
      scopes: [WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN],
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    })
    return key.value
  }

  function deleteIntegration(
    workspaceId: string,
    integrationId: string,
    key: string,
    opts: { token?: string; body?: unknown } = {}
  ) {
    return new TestClient().request<ApprovalRequired>(
      "DELETE",
      `/api/v1/workspaces/${workspaceId}/integrations/installations/${integrationId}`,
      opts.body,
      { Authorization: `Bearer ${key}`, ...(opts.token ? { [THREA_APPROVAL_HEADER]: opts.token } : {}) }
    )
  }

  function getApproval(workspaceId: string, approvalId: string, key: string) {
    return new TestClient().request<ApprovalView>(
      "GET",
      `/api/v1/workspaces/${workspaceId}/approvals/${approvalId}`,
      undefined,
      { Authorization: `Bearer ${key}` }
    )
  }

  async function requestApproval(workspaceId: string, integrationId: string, key: string): Promise<string> {
    const asked = await deleteIntegration(workspaceId, integrationId, key)
    expect(asked).toMatchObject({ status: 403, data: { code: "APPROVAL_REQUIRED" } })
    return asked.data.details.approvalId
  }

  async function answer(
    client: TestClient,
    workspaceId: string,
    approvalId: string,
    optionId: "approve" | "deny",
    note?: string
  ) {
    return client.post(`/api/workspaces/${workspaceId}/decisions/${approvalId}/resolve`, {
      optionId,
      version: 1,
      ...(note === undefined ? {} : { note }),
    })
  }

  async function approvedToken(seeded: Awaited<ReturnType<typeof seed>>): Promise<string> {
    const approvalId = await requestApproval(seeded.workspaceId, seeded.integrationId, seeded.laptopKey)
    expect((await answer(seeded.client, seeded.workspaceId, approvalId, "approve")).status).toBe(200)
    const polled = await getApproval(seeded.workspaceId, approvalId, seeded.laptopKey)
    return polled.data.data.token!
  }

  async function integrationStatus(workspaceId: string, integrationId: string): Promise<string | undefined> {
    return (await WorkspaceIntegrationRepository.findByWorkspaceAndId(pool, workspaceId, integrationId))?.status
  }

  test("a key's gated call waits for a human, then runs once with the approval token", async () => {
    const seeded = await seed()
    const { client, workspaceId, integrationId, laptopKey } = seeded

    const asked = await deleteIntegration(workspaceId, integrationId, laptopKey)
    const approvalId = asked.data.details.approvalId
    expect({
      status: asked.status,
      code: asked.data.code,
      approvalId,
      expiresAt: asked.data.details.expiresAt,
    }).toEqual({
      status: 403,
      code: "APPROVAL_REQUIRED",
      approvalId: expect.stringMatching(/^dreq_/),
      expiresAt: expect.any(String),
    })
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.ACTIVE)

    const askedAgain = await deleteIntegration(workspaceId, integrationId, laptopKey)
    expect(askedAgain.data.details.approvalId).toBe(approvalId)

    const pendingBinding = await pool.query<{ api_key_id: string; request_sha256: string }>(
      `SELECT d.requester_user_api_key_id AS api_key_id, a.request_sha256
       FROM agent_approvals a JOIN decision_requests d ON d.id = a.decision_request_id
       WHERE a.decision_request_id = $1`,
      [approvalId]
    )
    let cardsBuilt = 0
    const duplicate = await new DecisionService({
      pool,
      botChannelService: { isStreamActionableForBot: async () => false },
    }).requestAgentApproval({
      workspaceId,
      apiKeyId: pendingBinding.rows[0]!.api_key_id,
      operationId: "deleteIntegration",
      requestSha256: pendingBinding.rows[0]!.request_sha256,
      userId: seeded.userId,
      buildCard: async () => {
        cardsBuilt += 1
        throw new Error("a pending duplicate must not build a card")
      },
    })
    expect({ id: duplicate.id, cardsBuilt }).toEqual({ id: approvalId, cardsBuilt: 0 })

    const [systemStream] = await listStreams(client, workspaceId, ["system"])
    const cards = await listEvents(client, workspaceId, systemStream!.id, ["decision:requested"])
    expect(cards.map((event) => event.payload)).toEqual([
      expect.objectContaining({
        decisionId: approvalId,
        decision: expect.objectContaining({
          title: 'Your agent (key "laptop") wants to disconnect the Linear integration for "Acme"',
          status: "open",
          options: [
            { id: "deny", label: "Deny", tone: "destructive" },
            { id: "approve", label: "Approve", tone: "primary" },
          ],
          allowNote: true,
        }),
        approval: {
          requesterKeyName: "laptop",
          subject: {
            kind: "disconnectIntegration",
            provider: "linear",
            accountName: "Acme",
            repositories: { names: [], count: 0 },
          },
        },
      }),
    ])

    const pending = await getApproval(workspaceId, approvalId, laptopKey)
    expect(pending.data.data).toMatchObject({ status: "pending", operationId: "deleteIntegration" })
    expect(pending.data.data.token).toBeUndefined()

    expect((await answer(client, workspaceId, approvalId, "approve")).status).toBe(200)

    const approved = await getApproval(workspaceId, approvalId, laptopKey)
    const token = approved.data.data.token!
    expect({ status: approved.data.data.status, token }).toEqual({
      status: "approved",
      token: expect.stringMatching(/^threa_ap_/),
    })

    const polledAgain = await getApproval(workspaceId, approvalId, laptopKey)
    expect(polledAgain.data.data.status).toBe("approved")
    expect(polledAgain.data.data.token).toBeUndefined()

    const retried = await deleteIntegration(workspaceId, integrationId, laptopKey, { token })
    expect(retried.status).toBe(204)
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.INACTIVE)
    expect((await getApproval(workspaceId, approvalId, laptopKey)).data.data.status).toBe("consumed")

    const replayed = await deleteIntegration(workspaceId, integrationId, laptopKey, { token })
    expect(replayed).toMatchObject({ status: 403, data: { code: "APPROVAL_INVALID" } })
  })

  test("a token is refused for a different request, operation or key, and after it expires", async () => {
    const seeded = await seed()
    const { client, userId, workspaceId, integrationId, laptopKey } = seeded
    const token = await approvedToken(seeded)

    const otherIntegration = await WorkspaceIntegrationRepository.upsert(pool, {
      id: workspaceIntegrationId(),
      workspaceId,
      provider: WorkspaceIntegrationProviders.GITHUB,
      status: WorkspaceIntegrationStatuses.ACTIVE,
      credentials: {},
      metadata: {},
      installedBy: userId,
      installationId: `gh_${seedCount}_${runId}`,
    })
    const otherKey = await createAdminKey(client, workspaceId, "desktop")

    const binding = await pool.query<{ approval_id: string; api_key_id: string; request_sha256: string }>(
      `SELECT a.decision_request_id AS approval_id, d.requester_user_api_key_id AS api_key_id, a.request_sha256
       FROM agent_approvals a JOIN decision_requests d ON d.id = a.decision_request_id
       WHERE a.workspace_id = $1`,
      [workspaceId]
    )
    const decisions = new DecisionService({ pool, botChannelService: { isStreamActionableForBot: async () => false } })
    const sameBinding = {
      workspaceId,
      apiKeyId: binding.rows[0]!.api_key_id,
      requestSha256: binding.rows[0]!.request_sha256,
      token,
    }
    const usability = {
      sameOperation: await decisions.isAgentApprovalUsable({ ...sameBinding, operationId: "deleteIntegration" }),
      otherOperation: await decisions.isAgentApprovalUsable({ ...sameBinding, operationId: "archiveStream" }),
    }
    expect(usability).toEqual({ sameOperation: true, otherOperation: false })

    expect({
      otherBody: (await deleteIntegration(workspaceId, integrationId, laptopKey, { token, body: { force: true } })).data
        .code,
      otherTarget: (await deleteIntegration(workspaceId, otherIntegration.id, laptopKey, { token })).data.code,
      otherKey: (await deleteIntegration(workspaceId, integrationId, otherKey, { token })).data.code,
    }).toEqual({
      otherBody: "APPROVAL_INVALID",
      otherTarget: "APPROVAL_INVALID",
      otherKey: "APPROVAL_INVALID",
    })
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.ACTIVE)

    await pool.query(
      `UPDATE agent_approvals SET capability_expires_at = NOW() - INTERVAL '1 second' WHERE workspace_id = $1`,
      [workspaceId]
    )
    const expired = await deleteIntegration(workspaceId, integrationId, laptopKey, { token })
    expect(expired).toMatchObject({ status: 403, data: { code: "APPROVAL_INVALID" } })
    const polled = await getApproval(workspaceId, binding.rows[0]!.approval_id, laptopKey)
    expect(polled.data.data.status).toBe("expired")
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.ACTIVE)
  })

  test("a denied approval never yields a token", async () => {
    const { client, workspaceId, integrationId, laptopKey } = await seed()
    const approvalId = await requestApproval(workspaceId, integrationId, laptopKey)

    expect((await answer(client, workspaceId, approvalId, "deny")).status).toBe(200)

    const denied = await getApproval(workspaceId, approvalId, laptopKey)
    expect(denied.data.data).toEqual({
      id: approvalId,
      operationId: "deleteIntegration",
      status: "denied",
      expiresAt: null,
      note: null,
    })
    const guessed = await deleteIntegration(workspaceId, integrationId, laptopKey, { token: "threa_ap_guess" })
    expect(guessed).toMatchObject({ status: 403, data: { code: "APPROVAL_INVALID" } })
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.ACTIVE)

    const askedAnew = await deleteIntegration(workspaceId, integrationId, laptopKey)
    expect(askedAnew.data.details.approvalId).not.toBe(approvalId)
  })

  test("the approver's note reaches the agent on approve and on deny", async () => {
    const { client, workspaceId, integrationId, laptopKey } = await seed()
    const approvedId = await requestApproval(workspaceId, integrationId, laptopKey)
    const pending = await getApproval(workspaceId, approvedId, laptopKey)
    expect((await answer(client, workspaceId, approvedId, "approve", "Only this once")).status).toBe(200)
    const approved = await getApproval(workspaceId, approvedId, laptopKey)

    const otherKey = await createAdminKey(client, workspaceId, "desktop")
    const deniedId = await requestApproval(workspaceId, integrationId, otherKey)
    expect((await answer(client, workspaceId, deniedId, "deny", "Archive it instead")).status).toBe(200)
    const denied = await getApproval(workspaceId, deniedId, otherKey)

    expect({
      pending: pending.data.data.note,
      approved: { status: approved.data.data.status, note: approved.data.data.note },
      denied: { status: denied.data.data.status, note: denied.data.data.note },
    }).toEqual({
      pending: null,
      approved: { status: "approved", note: "Only this once" },
      denied: { status: "denied", note: "Archive it instead" },
    })
  })

  test("the key cannot answer its own approval, and another key cannot read it", async () => {
    const { client, workspaceId, integrationId, laptopKey } = await seed()
    const approvalId = await requestApproval(workspaceId, integrationId, laptopKey)
    const otherKey = await createAdminKey(client, workspaceId, "desktop")

    const keyResolve = await new TestClient().request(
      "POST",
      `/api/workspaces/${workspaceId}/decisions/${approvalId}/resolve`,
      { optionId: "approve", version: 1 },
      { Authorization: `Bearer ${laptopKey}` }
    )
    expect([401, 403]).toContain(keyResolve.status)
    expect((await getApproval(workspaceId, approvalId, otherKey)).status).toBe(404)
    expect((await getApproval(workspaceId, approvalId, laptopKey)).data.data.status).toBe("pending")
  })

  test("archiving a bot reports its live keys and granted channels, and an integration its repositories", async () => {
    const { client, userId, workspaceId, integrationId } = await seed()
    const bot = await createBot(client, workspaceId, {
      type: "shared",
      name: "Release bot",
      slug: `release-bot-${seedCount}-${runId}`,
    })
    await createBotKey(client, workspaceId, bot.id, [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ], "retired")
    await pool.query("UPDATE bot_api_keys SET revoked_at = NOW() WHERE workspace_id = $1 AND name = 'retired'", [
      workspaceId,
    ])
    await createBotKey(client, workspaceId, bot.id, [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ], "deploys")
    const releases = await createChannel(client, workspaceId, `releases-${seedCount}-${runId}`)
    await grantBotStream(client, workspaceId, bot.id, releases.id)
    const github = await WorkspaceIntegrationRepository.upsert(pool, {
      id: workspaceIntegrationId(),
      workspaceId,
      provider: WorkspaceIntegrationProviders.GITHUB,
      status: WorkspaceIntegrationStatuses.ACTIVE,
      credentials: {},
      metadata: {
        organizationName: "acme",
        repositories: ["acme/api", "acme/web", "acme/docs", "acme/infra"].map((fullName) => ({
          fullName,
          private: true,
        })),
      },
      installedBy: userId,
      installationId: `gh_impact_${seedCount}_${runId}`,
    })
    const integrations = new WorkspaceIntegrationService({
      pool,
      github: { enabled: false, appId: "", appSlug: "", privateKey: "", integrationSecret: "s".repeat(32) },
      linear: {
        enabled: false,
        clientId: "",
        clientSecret: "",
        redirectUri: "",
        integrationSecret: "s".repeat(32),
      },
    })
    const botKeys = new BotApiKeyService(pool, { isMintingKeyLive: async () => true })

    expect({
      bot: await botKeys.archiveImpact(workspaceId, bot.id),
      github: await integrations.findIntegrationSummary(workspaceId, github.id),
      linear: await integrations.findIntegrationSummary(workspaceId, integrationId),
    }).toEqual({
      bot: { revokedKeys: { names: ["deploys"], count: 1 }, channelStreamIds: [releases.id] },
      github: {
        provider: "github",
        accountName: "acme",
        repositories: { names: ["acme/api", "acme/web", "acme/docs"], count: 4 },
      },
      linear: { provider: "linear", accountName: "Acme", repositories: { names: [], count: 0 } },
    })
  })

  async function cardFor(client: TestClient, workspaceId: string, approvalId: string) {
    const [systemStream] = await listStreams(client, workspaceId, ["system"])
    const cards = await listEvents(client, workspaceId, systemStream!.id, ["decision:requested"])
    const payload = cards.find((event) => (event.payload as { decisionId: string }).decisionId === approvalId)
      ?.payload as { decision: { title: string }; approval: unknown }
    return { title: payload.decision.title, approval: payload.approval }
  }

  function keyCall(method: string, path: string, key: string, body?: unknown) {
    return new TestClient().request<ApprovalRequired>(method, `/api/v1/workspaces/${path}`, body, {
      Authorization: `Bearer ${key}`,
    })
  }

  test("each gated call puts a server-built card on the approval event", async () => {
    const { client, userId, workspaceId, laptopKey } = await seed()
    const github = await WorkspaceIntegrationRepository.upsert(pool, {
      id: workspaceIntegrationId(),
      workspaceId,
      provider: WorkspaceIntegrationProviders.GITHUB,
      status: WorkspaceIntegrationStatuses.ACTIVE,
      credentials: {},
      metadata: {
        organizationName: "acme",
        repositories: [{ fullName: "acme/api", private: true }],
      },
      installedBy: userId,
      installationId: `gh_card_${seedCount}_${runId}`,
    })
    const bot = await createBot(client, workspaceId, {
      type: "shared",
      name: "Card bot",
      slug: `card-bot-${seedCount}-${runId}`,
    })
    await createBotKey(client, workspaceId, bot.id, [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ], "deploys")
    const weekOut = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString()
    const agent = await createUserKey(client, workspaceId, {
      name: "agent",
      scopes: [
        WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN,
        WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ,
        WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE,
      ],
      expiresAt: weekOut,
    })
    const botsKey = await createUserKey(client, workspaceId, {
      name: "bots",
      scopes: [WORKSPACE_PERMISSION_SCOPES.BOTS_MANAGE],
      expiresAt: weekOut,
    })
    const createExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const minted = await keyCall("POST", `${workspaceId}/me/api-keys`, agent.value, {
      name: "child",
      scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ],
      expiresAt: createExpiry,
    })
    expect(minted.status).toBe(201)
    const child = (minted.data as unknown as { data: { key: { id: string } } }).data.key

    const asked = {
      github: await keyCall("DELETE", `${workspaceId}/integrations/installations/${github.id}`, laptopKey),
      archive: await keyCall("POST", `${workspaceId}/bots/${bot.id}/archive`, botsKey.value),
      create: await keyCall("POST", `${workspaceId}/me/api-keys`, agent.value, {
        name: "ci",
        scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
        expiresAt: createExpiry,
      }),
      rescope: await keyCall("PATCH", `${workspaceId}/me/api-keys/${child.id}`, agent.value, {
        scopes: [WORKSPACE_PERMISSION_SCOPES.MESSAGES_READ, WORKSPACE_PERMISSION_SCOPES.MEMBERS_WRITE],
      }),
    }
    const card = async (key: keyof typeof asked) => {
      expect({ key, status: asked[key].status, code: asked[key].data.code }).toEqual({
        key,
        status: 403,
        code: "APPROVAL_REQUIRED",
      })
      return cardFor(client, workspaceId, asked[key].data.details.approvalId)
    }
    expect({
      github: await card("github"),
      archive: await card("archive"),
      create: await card("create"),
      rescope: await card("rescope"),
    }).toEqual({
      github: {
        title: 'Your agent (key "laptop") wants to disconnect the GitHub integration for "acme"',
        approval: {
          requesterKeyName: "laptop",
          subject: {
            kind: "disconnectIntegration",
            provider: "github",
            accountName: "acme",
            repositories: { names: ["acme/api"], count: 1 },
          },
        },
      },
      archive: {
        title: 'Your agent (key "bots") wants to archive the bot "Card bot", revoking its keys and channel access',
        approval: {
          requesterKeyName: "bots",
          subject: {
            kind: "archiveBot",
            bot: { id: bot.id, name: "Card bot" },
            revokedKeys: { names: ["deploys"], count: 1 },
            channelStreamIds: [],
          },
        },
      },
      create: {
        title: 'Your agent (key "agent") wants to create an API key "ci" with admin scopes members:write',
        approval: {
          requesterKeyName: "agent",
          subject: {
            kind: "grantKeyAdminScopes",
            key: { id: null, name: "ci" },
            addedScopes: ["members:write"],
            alsoGrantedScopes: ["messages:read"],
            keptScopes: [],
            expiresAt: new Date(createExpiry).toISOString(),
          },
        },
      },
      rescope: {
        title: 'Your agent (key "agent") wants to give the API key "child" admin scopes members:write',
        approval: {
          requesterKeyName: "agent",
          subject: {
            kind: "grantKeyAdminScopes",
            key: { id: child.id, name: "child" },
            addedScopes: ["members:write"],
            alsoGrantedScopes: [],
            keptScopes: ["messages:read"],
            expiresAt: new Date(createExpiry).toISOString(),
          },
        },
      },
    })
  })

  test("a browser session calling the gated operation is not asked for approval", async () => {
    const { client, workspaceId, integrationId } = await seed()

    const deleted = await client.request(
      "DELETE",
      `/api/v1/workspaces/${workspaceId}/integrations/installations/${integrationId}`,
      undefined,
      { [THREA_CLIENT_HEADER]: THREA_WEB_CLIENT }
    )

    expect(deleted.status).toBe(204)
    expect(await integrationStatus(workspaceId, integrationId)).toBe(WorkspaceIntegrationStatuses.INACTIVE)
  })
})
