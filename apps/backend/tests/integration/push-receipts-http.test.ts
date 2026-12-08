/**
 * Push receipt routes over real HTTP against the booted server: the token-only
 * receipt route (no cookie, its own capped parser ahead of the app-wide one,
 * Zod, no oracle) and the owner-only Send test poll.
 *
 * Run: bun test --preload ./tests/setup.ts tests/integration/push-receipts-http.test.ts
 */

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { Pool, type PoolClient } from "pg"
import { ANALYTICS_CONSENT_GRANTED, ANALYTICS_CONSENT_KEY } from "@threahq/types"
import { getTestDatabaseTarget } from "../test-database"
import { TestClient, createChannel, createWorkspace, getBaseUrl, joinWorkspace, loginAs } from "../client"
import { PushReceiptRepository } from "../../src/features/push"
import { E2eStreamsRepository } from "../../src/features/e2e-streams"
import { UserPreferencesRepository } from "../../src/features/user-preferences"
import { pushDeliveryId, pushSubscriptionId } from "../../src/lib/id"

const HOUR_MS = 60 * 60 * 1000
const testRunId = Math.random().toString(36).slice(2, 8)

function newToken(): string {
  return randomBytes(32).toString("base64url")
}

function hashOf(token: string): string {
  return createHash("sha256").update(token).digest("hex")
}

interface ReceiptState {
  receivedAt: Date | null
  outcome: string | null
  outcomeReason: string | null
  revokedAt: Date | null
  tokenHash: string | null
}

describe("push receipt routes", () => {
  let pool: Pool
  let owner: TestClient
  let other: TestClient
  let workspaceId: string
  let ownerUserId: string
  let channelId: string

  async function receiptState(id: string): Promise<ReceiptState> {
    const { rows } = await pool.query(
      `SELECT received_at, outcome, outcome_reason, revoked_at, token_hash FROM push_receipts WHERE id = $1`,
      [id]
    )
    const row = rows[0]
    return {
      receivedAt: row.received_at,
      outcome: row.outcome,
      outcomeReason: row.outcome_reason,
      revokedAt: row.revoked_at,
      tokenHash: row.token_hash,
    }
  }

  async function currentGrant(): Promise<string | null> {
    return UserPreferencesRepository.findOverrideGeneration(
      pool,
      workspaceId,
      ownerUserId,
      ANALYTICS_CONSENT_KEY,
      ANALYTICS_CONSENT_GRANTED
    )
  }

  /** Arm an automatic delivery receipt for the owner under their current grant; return its raw token and row id. */
  async function armDelivery(streamId: string | null = channelId): Promise<{ token: string; id: string }> {
    const token = newToken()
    const deliveryId = pushDeliveryId()
    const consentGeneration = await currentGrant()
    if (consentGeneration === null) throw new Error("owner has no consent grant to arm under")
    await PushReceiptRepository.armDelivery(pool, {
      workspaceId,
      userId: ownerUserId,
      deliveryId,
      subscriptionId: pushSubscriptionId(),
      streamId,
      tokenHash: hashOf(token),
      consentGeneration,
      capabilityExpiresAt: new Date(Date.now() + HOUR_MS),
      retainUntil: new Date(Date.now() + 24 * HOUR_MS),
    })
    const { rows } = await pool.query(`SELECT id FROM push_receipts WHERE delivery_id = $1`, [deliveryId])
    return { token, id: rows[0].id }
  }

  /** A raw POST with no cookie, the way a service worker of a parked account reports. */
  async function postReceipt(body: string, ws = workspaceId, contentType = "application/json") {
    const response = await fetch(`${getBaseUrl()}/api/workspaces/${ws}/push/receipts`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    })
    return { status: response.status, text: await response.text() }
  }

  /** Whether some backend queues on a lock `holder` owns within a few seconds. */
  async function waitForLockWaiter(holder: PoolClient): Promise<boolean> {
    const { rows } = await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")
    for (let i = 0; i < 100; i++) {
      const waiting = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`, [
        rows[0]!.pid,
      ])
      if ((waiting.rowCount ?? 0) > 0) return true
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    return false
  }

  function report(token: string, stage: string, extra: Record<string, unknown> = {}) {
    return postReceipt(JSON.stringify({ token, stage, ...extra }))
  }

  async function setConsent(client: TestClient, analyticsConsent: "granted" | "denied") {
    const { status } = await client.request("PATCH", `/api/workspaces/${workspaceId}/preferences`, {
      analyticsConsent,
    })
    if (status !== 200) throw new Error(`preferences update failed: ${status}`)
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: getTestDatabaseTarget().connectionUrl })
    owner = new TestClient()
    other = new TestClient()
    const ownerEmail = `receipt-owner-${testRunId}@test.com`
    await loginAs(owner, ownerEmail, "Receipt Owner")
    workspaceId = (await createWorkspace(owner, `Receipts ${testRunId}`)).id
    const { rows } = await pool.query(`SELECT id FROM users WHERE workspace_id = $1 AND email = $2`, [
      workspaceId,
      ownerEmail,
    ])
    ownerUserId = rows[0].id
    await loginAs(other, `receipt-other-${testRunId}@test.com`, "Receipt Other")
    await joinWorkspace(other, workspaceId)
    channelId = (await createChannel(owner, workspaceId, `receipts-${testRunId}`, "public")).id
  })

  beforeEach(async () => {
    await setConsent(owner, "granted")
  })

  afterAll(async () => {
    await pool.end()
  })

  test("should record a consenting delivery receipt from the token alone, with no cookie", async () => {
    const { token, id } = await armDelivery()

    const result = await report(token, "received")

    expect(result.status).toBe(204)
    expect(await receiptState(id)).toMatchObject({ receivedAt: expect.any(Date), outcome: null, revokedAt: null })
  })

  test("should keep a created outcome whatever arrives after it, and let a created report replace an earlier failure or suppression", async () => {
    const createdFirst = await armDelivery()
    const failedFirst = await armDelivery()
    const suppressedFirst = await armDelivery()
    const stamps = async () =>
      (
        await pool.query<{ receivedStamp: string | null; outcomeStamp: string | null }>(
          `SELECT received_at::text AS "receivedStamp", outcome_at::text AS "outcomeStamp"
             FROM push_receipts WHERE id = $1`,
          [suppressedFirst.id]
        )
      ).rows[0]!

    const suppressedStatuses = [
      (await report(suppressedFirst.token, "received")).status,
      (await report(suppressedFirst.token, "suppressed", { reason: "presence" })).status,
    ]
    const whileSuppressed = { ...(await receiptState(suppressedFirst.id)), ...(await stamps()) }
    suppressedStatuses.push((await report(suppressedFirst.token, "notification_created")).status)
    const afterCreated = await stamps()
    const { rows: advanced } = await pool.query<{ advanced: boolean }>(
      "SELECT $1::timestamptz > $2::timestamptz AS advanced",
      [afterCreated.outcomeStamp, whileSuppressed.outcomeStamp]
    )

    const statuses = [
      (await report(createdFirst.token, "notification_created")).status,
      (await report(createdFirst.token, "received")).status,
      (await report(createdFirst.token, "creation_failed")).status,
      (await report(createdFirst.token, "suppressed", { reason: "presence" })).status,
      (await report(failedFirst.token, "creation_failed")).status,
      (await report(failedFirst.token, "suppressed", { reason: "presence" })).status,
      (await report(failedFirst.token, "notification_created")).status,
      (await report(failedFirst.token, "creation_failed")).status,
    ]

    const created = (tokenHash: string, receivedAt: unknown) => ({
      receivedAt,
      outcome: "notification_created",
      outcomeReason: null,
      revokedAt: null,
      tokenHash,
    })
    expect({
      statuses,
      createdFirst: await receiptState(createdFirst.id),
      failedFirst: await receiptState(failedFirst.id),
      suppressedStatuses,
      whileSuppressed: { outcome: whileSuppressed.outcome, outcomeReason: whileSuppressed.outcomeReason },
      suppressedFirst: await receiptState(suppressedFirst.id),
      receivedKept: afterCreated.receivedStamp === whileSuppressed.receivedStamp && afterCreated.receivedStamp !== null,
      outcomeAtAdvanced: advanced[0]!.advanced,
    }).toEqual({
      statuses: [204, 204, 204, 204, 204, 204, 204, 204],
      createdFirst: created(hashOf(createdFirst.token), expect.any(Date)),
      failedFirst: created(hashOf(failedFirst.token), null),
      suppressedStatuses: [204, 204, 204],
      whileSuppressed: { outcome: "suppressed", outcomeReason: "presence" },
      suppressedFirst: created(hashOf(suppressedFirst.token), expect.any(Date)),
      receivedKept: true,
      outcomeAtAdvanced: true,
    })
  })

  test("should answer 204 and change nothing for another workspace, an expired capability or an unknown token", async () => {
    const wrongWorkspace = await armDelivery()
    const expired = await armDelivery()
    await pool.query(`UPDATE push_receipts SET capability_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1`, [
      expired.id,
    ])
    const { id: otherWs } = await createWorkspace(owner, `Receipts other ${testRunId}`)

    const statuses = [
      (await postReceipt(JSON.stringify({ token: wrongWorkspace.token, stage: "received" }), otherWs)).status,
      (await report(expired.token, "received")).status,
      (await report(newToken(), "received")).status,
    ]

    expect({
      statuses,
      wrongWorkspace: (await receiptState(wrongWorkspace.id)).receivedAt,
      expired: (await receiptState(expired.id)).receivedAt,
    }).toEqual({ statuses: [204, 204, 204], wrongWorkspace: null, expired: null })
  })

  test("should revoke rather than record a delivery receipt once analytics consent is withdrawn", async () => {
    const { token, id } = await armDelivery()
    await setConsent(owner, "denied")

    const first = await report(token, "notification_created")
    await setConsent(owner, "granted")
    const replay = await report(token, "notification_created")

    expect({ first: first.status, replay: replay.status, state: await receiptState(id) }).toEqual({
      first: 204,
      replay: 204,
      state: { receivedAt: null, outcome: null, outcomeReason: null, revokedAt: expect.any(Date), tokenHash: null },
    })
  })

  test("should not record a delivery receipt when consent is withdrawn while the report is being checked", async () => {
    const { token, id } = await armDelivery()
    const withdrawal = await pool.connect()
    let reported: Promise<{ status: number }> | null = null
    let waitedOnWithdrawal = false
    try {
      await withdrawal.query("BEGIN")
      await UserPreferencesRepository.bulkSetOverrides(withdrawal, workspaceId, ownerUserId, [
        { key: "analyticsConsent", value: "denied" },
      ])
      reported = report(token, "notification_created")
      waitedOnWithdrawal = await waitForLockWaiter(withdrawal)
      await withdrawal.query("COMMIT")
    } catch (err) {
      await withdrawal.query("ROLLBACK")
      throw err
    } finally {
      withdrawal.release()
    }

    expect({ status: (await reported!).status, waitedOnWithdrawal, state: await receiptState(id) }).toEqual({
      status: 204,
      waitedOnWithdrawal: true,
      state: { receivedAt: null, outcome: null, outcomeReason: null, revokedAt: expect.any(Date), tokenHash: null },
    })
  })

  test("should revoke a delivery receipt whose stream's root became end-to-end encrypted after issuance", async () => {
    const scratchpad = (await createChannel(owner, workspaceId, `receipts-e2e-${testRunId}`, "private")).id
    const { token, id } = await armDelivery(scratchpad)
    await E2eStreamsRepository.markStreamE2e(pool, {
      streamId: scratchpad,
      workspaceId,
      ownerUserId,
      ownerUserKeyId: "e2ek_owner",
    })

    await report(token, "received")

    expect(await receiptState(id)).toMatchObject({ receivedAt: null, revokedAt: expect.any(Date), tokenHash: null })
  })

  test("should record an explicit test receipt with analytics denied and show it only to the test's owner", async () => {
    await setConsent(owner, "denied")
    const testId = pushDeliveryId()
    const token = newToken()
    const subscriptionId = pushSubscriptionId()
    const legacySubscriptionId = pushSubscriptionId()
    await PushReceiptRepository.insertTestDevices(pool, {
      workspaceId,
      userId: ownerUserId,
      testId,
      devices: [
        { subscriptionId, deviceKey: "dev-new", userAgent: "UA new", tokenHash: hashOf(token) },
        { subscriptionId: legacySubscriptionId, deviceKey: "dev-old", userAgent: null, tokenHash: null },
      ],
      capabilityExpiresAt: new Date(Date.now() + 10 * 60 * 1000),
      retainUntil: new Date(Date.now() + 24 * HOUR_MS),
    })
    await PushReceiptRepository.recordTestProviderOutcomes(pool, {
      workspaceId,
      testId,
      results: [
        { subscriptionId, outcome: "accepted", statusCode: 201 },
        { subscriptionId: legacySubscriptionId, outcome: "rejected", statusCode: 400 },
      ],
    })

    await report(token, "received")
    const path = `/api/workspaces/${workspaceId}/push/test/${testId}`
    const own = await owner.get(path)
    const foreign = await other.get(path)
    const missing = await owner.get(`/api/workspaces/${workspaceId}/push/test/${pushDeliveryId()}`)

    const expectedDevices = [
      {
        subscriptionId,
        deviceKey: "dev-new",
        userAgent: "UA new",
        outcome: "accepted",
        statusCode: 201,
        receipt: { expected: true, stage: "received", reason: null },
      },
      {
        subscriptionId: legacySubscriptionId,
        deviceKey: "dev-old",
        userAgent: null,
        outcome: "rejected",
        statusCode: 400,
        receipt: { expected: false, stage: null, reason: null },
      },
    ].sort((a, b) => a.subscriptionId.localeCompare(b.subscriptionId))
    expect({ own: own.status, body: own.data, foreign: foreign.status, missing: missing.status }).toEqual({
      own: 200,
      body: { testId, expiresAt: expect.any(String), devices: expectedDevices },
      foreign: 404,
      missing: 404,
    })
  })
})
