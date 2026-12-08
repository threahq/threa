import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "@threahq/backend-common"
import type { TestDatabase } from "@threahq/backend-common/test-database"
import type { IngestOp } from "@threahq/types"
import { ChannelMirror } from "../../src/mirror/channels"
import { InstallationMirror } from "../../src/mirror/installation"
import { UserMirror } from "../../src/mirror/users"
import { IngestPlanner } from "../../src/normalize/plan"
import { ChannelAllowlist } from "../../src/slack/allowlist"
import { SlackClient } from "../../src/slack/client"
import { MethodLimiter, SLACK_METHOD_SPACING_MS } from "../../src/slack/limiter"
import { sealSlackToken, SlackTokenRepository, SlackTokenSession } from "../../src/slack/tokens"
import type { SlackMethod } from "../../src/slack/types"
import { PlanDelivery } from "../../src/target/deliver"
import type { IngestTarget } from "../../src/target/target"
import { createBridgeTestDatabase, SYNTHETIC_SLACK, SYNTHETIC_TENANT_ID } from "../app"
import { startFakeSlack, type FakeSlack } from "../support/fake-slack"
import {
  installSyntheticTokens,
  routeSyntheticWorkspace,
  syntheticToken,
  type SyntheticWorkspace,
} from "../support/synthetic-workspace"

const zeroSpacing = Object.fromEntries(Object.keys(SLACK_METHOD_SPACING_MS).map((method) => [method, 0])) as Record<
  SlackMethod,
  number
>
const ADA = "U0SYNTHA1"
const REINSTALLED_TOKEN = `${syntheticToken(ADA)}-reinstalled`

describe("a user token Slack refuses as dead", () => {
  let db: TestDatabase
  let fakeSlack: FakeSlack
  let workspace: SyntheticWorkspace
  let slack: SlackClient
  let planner: IngestPlanner
  let delivery: PlanDelivery
  const sent: IngestOp[] = []

  beforeAll(async () => {
    db = await createBridgeTestDatabase("tokens")
    fakeSlack = startFakeSlack()
    slack = new SlackClient({ baseUrl: fakeSlack.baseUrl, limiter: new MethodLimiter({ spacingMs: zeroSpacing }) })
    const deps = { pool: db.pool, slack, tenantId: SYNTHETIC_TENANT_ID }
    const users = new UserMirror(deps)
    const channels = new ChannelMirror(deps)
    planner = new IngestPlanner({
      users,
      channels,
      installation: new InstallationMirror(deps),
      channelAllowlist: new ChannelAllowlist(null),
    })
    const target: IngestTarget = {
      deliver: async (ops) => {
        sent.push(...ops)
        return ops.map((_, index) => ({ index, status: "applied" as const, recordId: null }))
      },
      vouch: async () => {
        throw new Error("Nothing here signs anyone in")
      },
      listOffContainers: async () => [],
    }
    delivery = new PlanDelivery({ pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, target, planner, users, channels })
  })

  afterAll(async () => {
    await fakeSlack?.stop()
    await db?.cleanup()
  })

  beforeEach(async () => {
    await db.pool.query(sql`TRUNCATE slack_users, slack_channels, slack_installation, slack_user_tokens`)
    await installSyntheticTokens(db.pool, [ADA])
    workspace = routeSyntheticWorkspace(fakeSlack)
    fakeSlack.calls.length = 0
    sent.length = 0
  })

  const session = () =>
    new SlackTokenSession({ pool: db.pool, tenantId: SYNTHETIC_TENANT_ID, tokenSecret: SYNTHETIC_SLACK.tokenSecret })

  async function reinstall(): Promise<void> {
    await SlackTokenRepository.upsert(db.pool, {
      tenantId: SYNTHETIC_TENANT_ID,
      slackUserId: ADA,
      teamId: SYNTHETIC_TENANT_ID,
      tokenSealed: sealSlackToken({
        tokenSecret: SYNTHETIC_SLACK.tokenSecret,
        tenantId: SYNTHETIC_TENANT_ID,
        slackUserId: ADA,
        token: REINSTALLED_TOKEN,
      }),
      scopes: "channels:history",
    })
  }

  async function storedTokens(): Promise<Array<{ slack_user_id: string; version: number }>> {
    const result = await db.pool.query<{ slack_user_id: string; version: number }>(sql`
      SELECT slack_user_id, version FROM slack_user_tokens WHERE tenant_id = ${SYNTHETIC_TENANT_ID}
    `)
    return result.rows
  }

  test("1. after a reinstall mid-job, the job retries with the new token and revokes nothing", async () => {
    const job = session()
    await job.withToken(async () => true)
    workspace.deadTokens.add(syntheticToken(ADA))
    await reinstall()
    const reinstalled = await storedTokens()

    const channel = await job.withToken(({ token }) => slack.conversationsInfo(token, "C0SYNTH01"))
    const revocations = planner.planRevocations(job)

    expect({
      channel: channel?.id,
      tokensUsed: fakeSlack.callsOf("conversations.info").map((call) => call.token),
      revocations,
      stored: await storedTokens(),
    }).toEqual({
      channel: "C0SYNTH01",
      tokensUsed: [syntheticToken(ADA), REINSTALLED_TOKEN],
      revocations: null,
      stored: reinstalled,
    })
  })

  test("2. a token still dead at the version that failed is revoked in memory and deleted", async () => {
    const job = session()
    workspace.deadTokens.add(syntheticToken(ADA))

    const channel = await job.withToken(({ token }) => slack.conversationsInfo(token, "C0SYNTH01"))
    const plan = planner.planRevocations(job)
    const outcome = await delivery.deliver(job, plan!)

    expect({ channel, outcome, sent, stored: await storedTokens() }).toEqual({
      channel: null,
      outcome: { kind: "delivered" },
      sent: [{ op: "user.revoke_keys", externalId: ADA, occurredAt: expect.any(String) }],
      stored: [],
    })
  })

  test("3. a reinstall landing after the revocation was planned keeps its new token", async () => {
    const job = session()
    workspace.deadTokens.add(syntheticToken(ADA))
    await job.withToken(({ token }) => slack.conversationsInfo(token, "C0SYNTH01"))
    const plan = planner.planRevocations(job)

    const [installed] = await storedTokens()
    await reinstall()
    const reinstalled = await storedTokens()
    await delivery.deliver(job, plan!)

    expect({ newVersion: reinstalled[0]!.version > installed!.version, stored: await storedTokens() }).toEqual({
      newVersion: true,
      stored: reinstalled,
    })
  })

  test("4. a user retired and installed again never gets back a version an older job still holds", async () => {
    const [installed] = await storedTokens()
    await SlackTokenRepository.deleteMany(db.pool, SYNTHETIC_TENANT_ID, [
      { slackUserId: ADA, version: installed!.version },
    ])
    await reinstall()
    const [reinstalled] = await storedTokens()

    expect(reinstalled!.version).toBeGreaterThan(installed!.version)
  })
})
