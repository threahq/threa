import { describe, it, expect, spyOn, beforeEach, afterEach } from "bun:test"
import webpush from "web-push"
import { randomBytes } from "node:crypto"
import type { Pool } from "pg"
import { ActivityTypes, PrefNotificationLevels, type PrefNotificationLevel } from "@threahq/types"
import { DisabledAnalyticsReporter } from "@threahq/backend-common"
import { PushService, streamPushTopic } from "./service"
import { PushTelemetry } from "./telemetry"
import { PushSubscriptionRepository } from "./repository"
import { UserSessionRepository } from "./session-repository"
import type { ActivityCreatedOutboxPayload } from "../../lib/outbox"

function makeActivityPayload(): ActivityCreatedOutboxPayload {
  return {
    workspaceId: "ws_1",
    targetUserId: "usr_1",
    activity: {
      id: "act_1",
      activityType: ActivityTypes.MESSAGE,
      streamId: "stream_1",
      messageId: "msg_1",
      actorId: "usr_2",
      actorType: "user",
      context: {},
      createdAt: new Date().toISOString(),
      isSelf: false,
      emoji: null,
    },
  }
}

/** A browser-shaped registration: p256dh is an uncompressed P-256 point, auth 16 random bytes. */
function registrationKeys(): { p256dh: string; auth: string } {
  return { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") }
}

const EVENT = { id: 1n, createdAt: new Date() }

const fakePool = {
  connect: async () => ({ query: async () => ({ rows: [] }), release: () => {} }),
} as unknown as Pool

function makeService(
  isNotificationPaused: boolean,
  level: PrefNotificationLevel = PrefNotificationLevels.ALL,
  quiet: { enabled: boolean; isOutsideWorkingHours: (at: Date) => Promise<boolean> } = {
    enabled: false,
    isOutsideWorkingHours: async () => false,
  }
): PushService {
  const keys = webpush.generateVAPIDKeys()
  return new PushService({
    pool: fakePool,
    telemetry: new PushTelemetry({ reporter: new DisabledAnalyticsReporter() }),
    vapidConfig: { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: "mailto:test@example.com" },
    lookups: {
      getUserPushPreferences: async () => ({
        notificationLevel: level,
        pushActions: ["mark_read", "remind"],
        pushReminderMinutes: 5,
        pushQuickReaction: "👍",
        quietOutsideWorkingHours: quiet.enabled,
        workSchedule: null,
        timezone: "UTC",
      }),
      isNotificationPaused: async () => isNotificationPaused,
      isOutsideWorkingHours: async (_workspaceId, _userId, _prefs, at) => quiet.isOutsideWorkingHours(at),
      getStreamType: async () => "channel",
      getWorkosUserId: async () => "workos_1",
      resolveActivityPush: async () => ({ valid: false, reason: "gone" }),
      resolveFiredReminder: async () => null,
      isRewrapOutstanding: async () => false,
      findAnalyticsConsentGrant: async () => null,
      isE2eRootedStream: async () => false,
    },
  })
}

describe("PushService do-not-disturb gating", () => {
  let findByUserId: ReturnType<typeof spyOn>

  beforeEach(() => {
    findByUserId = spyOn(PushSubscriptionRepository, "findByUserId").mockResolvedValue([])
  })

  afterEach(() => {
    findByUserId.mockRestore()
  })

  it("does not deliver — or even resolve devices — while notifications are paused", async () => {
    await makeService(true).planActivityPush(EVENT, makeActivityPayload())
    expect(findByUserId).not.toHaveBeenCalled()
  })

  it("suppresses the ring push while notifications are paused (the socket ring still fires)", async () => {
    await makeService(true).deliverCallRing({
      workspaceId: "ws_1",
      targetUserId: "usr_1",
      attemptId: "callinv_01ABCDEF",
      callId: "call_1",
      streamId: "stream_dm",
      inviter: { id: "usr_2", name: "Ada" },
      mode: "video",
      expiresAt: "2026-07-19T12:00:45.000Z",
      ringedAt: "2026-07-19T12:00:00.000Z",
    })
    expect(findByUserId).not.toHaveBeenCalled()
  })

  it("should send no ring cancel push when the ring was suppressed by do-not-disturb", async () => {
    await makeService(true).deliverCallRingCancel({
      workspaceId: "ws_1",
      targetUserId: "usr_1",
      attemptId: "callinv_01ABCDEF",
      callId: "call_1",
      outcome: "expired",
      ringedAt: "2026-07-19T12:00:00.000Z",
    })
    expect(findByUserId).not.toHaveBeenCalled()
  })

  it("never plans a push for a saved_reminder activity row: saved_reminder:fired owns that push", async () => {
    const payload = makeActivityPayload()
    payload.activity.activityType = ActivityTypes.SAVED_REMINDER
    await makeService(false).planActivityPush(EVENT, payload)
    expect(findByUserId).not.toHaveBeenCalled()
  })
})

describe("PushService quiet outside working hours", () => {
  let findByUserId: ReturnType<typeof spyOn>

  beforeEach(() => {
    findByUserId = spyOn(PushSubscriptionRepository, "findByUserId").mockResolvedValue([])
  })

  afterEach(() => {
    findByUserId.mockRestore()
  })

  const ring = {
    workspaceId: "ws_1",
    targetUserId: "usr_1",
    attemptId: "callinv_01ABCDEF",
    callId: "call_1",
    streamId: "stream_dm",
    inviter: { id: "usr_2", name: "Ada" },
    mode: "video" as const,
    expiresAt: "2026-07-19T12:00:45.000Z",
    ringedAt: "2026-07-19T12:00:00.000Z",
  }

  it("suppresses activity and ring pushes outside working hours when the setting is on", async () => {
    const service = makeService(false, PrefNotificationLevels.ALL, {
      enabled: true,
      isOutsideWorkingHours: async () => true,
    })
    await service.planActivityPush(EVENT, makeActivityPayload())
    await service.deliverCallRing(ring)
    expect(findByUserId).not.toHaveBeenCalled()
  })

  it("should cancel a ring sent just before quiet hours when it settles after they start", async () => {
    const quietFrom = new Date("2026-07-19T17:00:00.000Z")
    const asked: string[] = []
    const service = makeService(false, PrefNotificationLevels.ALL, {
      enabled: true,
      isOutsideWorkingHours: async (at) => {
        asked.push(at.toISOString())
        return at >= quietFrom
      },
    })
    const ringedAt = "2026-07-19T16:59:40.000Z"
    await service.deliverCallRing({ ...ring, ringedAt })
    await service.deliverCallRingCancel({
      workspaceId: ring.workspaceId,
      targetUserId: ring.targetUserId,
      attemptId: ring.attemptId,
      callId: ring.callId,
      outcome: "expired",
      ringedAt,
    })
    expect({ asked, deviceLookups: findByUserId.mock.calls.length }).toEqual({
      asked: [ringedAt, ringedAt],
      deviceLookups: 2,
    })
  })
})

describe("PushService delivery options", () => {
  const subscription = {
    id: "push_sub_1",
    workspaceId: "ws_1",
    userId: "usr_1",
    endpoint: "https://push.example.com/sub",
    ...registrationKeys(),
    deviceKey: "device1",
    userAgent: null,
    generation: 1,
    receiptVersion: null,
    createdAt: new Date(),
    updatedAt: new Date(), // fresh re-registration → passes the session-expiry check
  }

  let findByUserId: ReturnType<typeof spyOn>
  let sendNotification: ReturnType<typeof spyOn>

  beforeEach(() => {
    findByUserId = spyOn(PushSubscriptionRepository, "findByUserId").mockResolvedValue([subscription])
    sendNotification = spyOn(webpush, "sendNotification").mockResolvedValue({
      statusCode: 201,
      body: "",
      headers: {},
    })
  })

  afterEach(() => {
    findByUserId.mockRestore()
    sendNotification.mockRestore()
  })

  it("sends a call ring with high urgency, a 45s TTL, and an attempt-keyed topic", async () => {
    await makeService(false).deliverCallRing({
      workspaceId: "ws_1",
      targetUserId: "usr_1",
      attemptId: "callinv_01ABCDEF",
      callId: "call_1",
      streamId: "stream_dm",
      inviter: { id: "usr_2", name: "Ada" },
      mode: "video",
      expiresAt: "2026-07-19T12:00:45.000Z",
      ringedAt: "2026-07-19T12:00:00.000Z",
    })

    expect(sendNotification).toHaveBeenCalledTimes(1)
    const [, payload, options] = sendNotification.mock.calls[0] as [unknown, string, Record<string, unknown>]
    expect(JSON.parse(payload).data).toMatchObject({ kind: "call_ring", attemptId: "callinv_01ABCDEF", mode: "video" })
    expect(options).toEqual({ timeout: 10_000, TTL: 45, urgency: "high", topic: "01ABCDEFc" })
  })

  it("should ring every device of the invitee when one device is currently focused", async () => {
    const now = new Date()
    const phone = { ...subscription, id: "push_sub_2", endpoint: "https://push.example.com/phone", deviceKey: "phone" }
    findByUserId.mockResolvedValue([subscription, phone])
    const getActiveSessions = spyOn(UserSessionRepository, "getActiveSessions").mockResolvedValue([
      {
        id: "session_1",
        workspaceId: "ws_1",
        userId: "usr_1",
        deviceKey: subscription.deviceKey,
        lastActiveAt: now,
        lastFocusedAt: now,
        lastInteractionAt: now,
        createdAt: now,
      },
    ])
    const getRecentDeviceKeys = spyOn(UserSessionRepository, "getRecentDeviceKeys").mockResolvedValue(
      new Set([subscription.deviceKey, phone.deviceKey])
    )

    await makeService(false).deliverCallRing({
      workspaceId: "ws_1",
      targetUserId: "usr_1",
      attemptId: "callinv_01ABCDEF",
      callId: "call_1",
      streamId: "stream_dm",
      inviter: { id: "usr_2", name: "Ada" },
      mode: "video",
      expiresAt: "2026-07-19T12:00:45.000Z",
      ringedAt: "2026-07-19T12:00:00.000Z",
    })
    getActiveSessions.mockRestore()
    getRecentDeviceKeys.mockRestore()

    const endpoints = sendNotification.mock.calls.map((call: unknown[]) => (call[0] as { endpoint: string }).endpoint)
    expect({ endpoints: endpoints.toSorted() }).toEqual({
      endpoints: [phone.endpoint, subscription.endpoint].toSorted(),
    })
  })

  it("records a stored registration whose keys cannot be encrypted to as invalid, without sending", async () => {
    findByUserId.mockResolvedValue([{ ...subscription, p256dh: "not-a-p256-point", auth: "short" }])

    const result = await makeService(false).deliverTestPush("ws_1", "usr_1")

    expect(sendNotification).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      attempted: 1,
      accepted: 0,
      failed: 1,
      devices: [{ subscriptionId: subscription.id, outcome: "invalid_registration", statusCode: null }],
    })
  })
})

describe("streamPushTopic", () => {
  it("should give different topics within 32 chars when the same stream id is in two workspaces", () => {
    const streamId = "stream_01ARZ3NDEKTSV4RRFFQ69G5FAV"
    const first = streamPushTopic("ws_01ARZ3NDEKTSV4RRFFQ69G5FAA", streamId, "m")
    const second = streamPushTopic("ws_01ARZ3NDEKTSV4RRFFQ69G5FAB", streamId, "m")

    expect({ distinct: first !== second, lengths: [first.length, second.length] }).toEqual({
      distinct: true,
      lengths: [32, 32],
    })
  })
})
