import { describe, test, expect, beforeAll, afterAll, afterEach, beforeEach, spyOn } from "bun:test"
import type { Pool } from "pg"
import * as webpush from "web-push"
import { createHash, randomBytes } from "node:crypto"
import {
  PushSubscriptionRepository,
  PushService,
  UserSessionRepository,
  PushTelemetry,
  type PushPreferences,
} from "../../src/features/push"
import { PUSH_HEALTH_EVENTS } from "../../src/features/push/telemetry"
import { DisabledAnalyticsReporter, type AnalyticsEvent, type AnalyticsReporter } from "@threahq/backend-common"
import { workspaceId, userId, streamId, messageId, activityId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"
import { drainDuePushJobs } from "./push-queue-helpers"
import {
  PrefNotificationLevels,
  ActivityTypes,
  StreamTypes,
  DEFAULT_PUSH_ACTIONS,
  DEFAULT_PUSH_REMINDER_MINUTES,
  DEFAULT_PUSH_QUICK_REACTION,
  type PrefNotificationLevel,
  type StreamType,
} from "@threahq/types"
import type { ActivityCreatedOutboxPayload } from "../../src/lib/outbox"

function pushPreferences(notificationLevel: PrefNotificationLevel): PushPreferences {
  return {
    notificationLevel,
    pushActions: [...DEFAULT_PUSH_ACTIONS],
    pushReminderMinutes: DEFAULT_PUSH_REMINDER_MINUTES,
    pushQuickReaction: DEFAULT_PUSH_QUICK_REACTION,
    quietOutsideWorkingHours: false,
    workSchedule: null,
    timezone: "UTC",
  }
}

class RecordingReporter implements AnalyticsReporter {
  events: AnalyticsEvent[] = []
  captureException(): void {}
  captureEvent(event: AnalyticsEvent): void {
    this.events.push(event)
  }
  async shutdown(): Promise<void> {}
}

function registrationKeys(): { p256dh: string; auth: string } {
  return { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString("base64url") }
}

const sendSpy = spyOn(webpush, "sendNotification").mockResolvedValue({} as any)

describe("Push Notifications", () => {
  let pool: Pool
  let testWorkspaceId: string
  let testUserId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await pool.query("DELETE FROM push_subscriptions")
    await pool.query("DELETE FROM push_deliveries")
    await pool.query("DELETE FROM push_delivery_plans")
    await pool.query("DELETE FROM user_sessions")
    testWorkspaceId = workspaceId()
    testUserId = userId()
    sendSpy.mockReset()
    sendSpy.mockResolvedValue({} as any)
  })

  afterEach(async () => {
    await pool.query("DELETE FROM push_receipts WHERE workspace_id = $1", [testWorkspaceId])
  })

  describe("PushSubscriptionRepository", () => {
    test("insert upserts keys when same (workspace, user, endpoint)", async () => {
      const params = {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/upsert",
        p256dh: "original-p256dh",
        auth: "original-auth",
        deviceKey: "device-xyz",
      }

      const first = await PushSubscriptionRepository.insert(pool, params)

      const second = await PushSubscriptionRepository.insert(pool, {
        ...params,
        p256dh: "updated-p256dh",
        auth: "updated-auth",
      })

      expect(second).toMatchObject({ id: first.id, p256dh: "updated-p256dh", auth: "updated-auth" })

      const all = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(all).toHaveLength(1)
    })
  })

  describe("UserSessionRepository", () => {
    test("upsert with interacted=true sets lastInteractionAt; preserved across non-interacting upserts", async () => {
      const session = await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-interaction-1",
        interacted: true,
      })

      expect(session.lastInteractionAt).toBeInstanceOf(Date)

      const updated = await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-interaction-1",
        interacted: false,
      })

      expect(updated.lastInteractionAt).toBeInstanceOf(Date)
      expect(updated.lastInteractionAt!.getTime()).toBe(session.lastInteractionAt!.getTime())
    })

    test("getActiveSessions returns sessions within window, excludes stale ones", async () => {
      await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "active-device",
      })

      const staleSession = await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "stale-device",
      })
      await pool.query(`UPDATE user_sessions SET last_active_at = now() - interval '5 minutes' WHERE id = $1`, [
        staleSession.id,
      ])

      const active = await UserSessionRepository.getActiveSessions(pool, testWorkspaceId, testUserId, 60_000)

      expect(active).toHaveLength(1)
      expect(active[0].deviceKey).toBe("active-device")
    })
  })

  describe("PushService.subscribe (cap enforcement)", () => {
    function createService() {
      return new PushService({
        pool,
        telemetry: new PushTelemetry({ reporter: new DisabledAnalyticsReporter() }),
        vapidConfig: {
          publicKey: "BM1RQ2UEVpAlbEgYOQ3bDrGAOrJGBmmh4_4UkmtGRzhi-5WPFmPuJbA6zv4kCp0iycvTaH6eveCXedCE0xSnZbk",
          privateKey: "eHUfakWGHrS4ft0HiSGyhTOBCQJ9VAKWl4XK53qsjMg",
          subject: "mailto:test@threa.app",
        },
        lookups: {
          isWorkspaceMember: async () => true,
          getUserPushPreferences: async () => pushPreferences(PrefNotificationLevels.ALL),
          isNotificationPaused: async () => false,
          isOutsideWorkingHours: async () => false,
          getStreamType: async () => StreamTypes.CHANNEL,
          getWorkosUserId: async () => null,
          resolveActivityPush: async () => ({ valid: false, reason: "gone" }),
          resolveFiredReminder: async () => null,
          isRewrapOutstanding: async () => false,
          findAnalyticsConsentGrant: async () => null,
          isE2eRootedStream: async () => false,
        },
      })
    }

    test("evicts oldest subscription when at cap", async () => {
      const service = createService()

      for (let i = 0; i < 10; i++) {
        await service.subscribe({
          workspaceId: testWorkspaceId,
          userId: testUserId,
          endpoint: `https://push.example.com/sub/cap-${i}`,
          p256dh: `p${i}`,
          auth: `a${i}`,
          deviceKey: `d${i}`,
        })
      }

      const allBefore = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(allBefore).toHaveLength(10)
      const oldestId = allBefore[allBefore.length - 1].id
      await pool.query(`UPDATE push_subscriptions SET updated_at = now() - interval '1 hour' WHERE id = $1`, [oldestId])

      const newSub = await service.subscribe({
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/cap-new",
        p256dh: "pNew",
        auth: "aNew",
        deviceKey: "dNew",
      })

      const allAfter = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(allAfter).toHaveLength(10)
      expect(allAfter.map((s) => s.id)).toContain(newSub.id)
      expect(allAfter.map((s) => s.id)).not.toContain(oldestId)
    })
  })

  describe("PushService activity push (planned, then sent by the push.deliver worker)", () => {
    const plannedActivities = new Map<string, ActivityCreatedOutboxPayload["activity"]>()
    let nextEventId = 1n

    async function deliver(service: PushService, payload: ActivityCreatedOutboxPayload) {
      plannedActivities.set(payload.activity.id, payload.activity)
      await service.planActivityPush({ id: nextEventId++, createdAt: new Date() }, payload)
      await drainDuePushJobs(pool, service, testWorkspaceId)
    }

    async function createRecentInactiveSession(wId: string, uId: string, deviceKey = "d") {
      const s = await UserSessionRepository.upsert(pool, { workspaceId: wId, userId: uId, deviceKey })
      await pool.query(`UPDATE user_sessions SET last_active_at = now() - interval '2 minutes' WHERE id = $1`, [s.id])
    }

    async function backdateSubscriptionRegistration(endpoint: string, interval: string) {
      await pool.query(`UPDATE push_subscriptions SET updated_at = now() - $2::interval WHERE endpoint = $1`, [
        endpoint,
        interval,
      ])
    }

    function makePayload(overrides?: Partial<ActivityCreatedOutboxPayload>): ActivityCreatedOutboxPayload {
      return {
        workspaceId: testWorkspaceId,
        targetUserId: testUserId,
        activity: {
          id: activityId(),
          activityType: ActivityTypes.MENTION,
          streamId: streamId(),
          messageId: messageId(),
          actorId: userId(),
          actorType: "user",
          context: { contentPreview: "Hello", streamName: "general" },
          createdAt: new Date().toISOString(),
          isSelf: false,
        },
        ...overrides,
      }
    }

    function createServiceWithLookups(overrides?: {
      member?: boolean
      notificationLevel?: PrefNotificationLevel
      notificationPaused?: boolean
      streamType?: StreamType | null
      workosUserId?: string | null
      telemetry?: PushTelemetry
    }) {
      return new PushService({
        pool,
        telemetry: overrides?.telemetry ?? new PushTelemetry({ reporter: new DisabledAnalyticsReporter() }),
        vapidConfig: {
          publicKey: "BM1RQ2UEVpAlbEgYOQ3bDrGAOrJGBmmh4_4UkmtGRzhi-5WPFmPuJbA6zv4kCp0iycvTaH6eveCXedCE0xSnZbk",
          privateKey: "eHUfakWGHrS4ft0HiSGyhTOBCQJ9VAKWl4XK53qsjMg",
          subject: "mailto:test@threa.app",
        },
        lookups: {
          isWorkspaceMember: async () => overrides?.member ?? true,
          getUserPushPreferences: async () =>
            pushPreferences(overrides?.notificationLevel ?? PrefNotificationLevels.ALL),
          isNotificationPaused: async () => overrides?.notificationPaused ?? false,
          isOutsideWorkingHours: async () => false,
          getStreamType: async (_workspaceId) => overrides?.streamType ?? StreamTypes.CHANNEL,
          getWorkosUserId: async () => overrides?.workosUserId ?? null,
          resolveActivityPush: async ({ activityId, plannedStreamId }) => {
            const activity = plannedActivities.get(activityId)
            if (!activity) return { valid: false, reason: "gone" }
            const context = activity.context as Record<string, string | undefined>
            return {
              valid: true,
              source: {
                activityId,
                activityType: activity.activityType,
                streamId: plannedStreamId,
                messageId: activity.messageId,
                contentMarkdown: context.contentPreview ?? null,
                encrypted: false,
                streamName: context.streamName ?? null,
                authorName: context.authorName ?? null,
                authorAvatarUrl: context.authorAvatarUrl,
                emoji: context.emoji ?? null,
                mode: context.mode ?? null,
              },
            }
          },
          resolveFiredReminder: async () => null,
          isRewrapOutstanding: async () => false,
          findAnalyticsConsentGrant: async () => null,
          isE2eRootedStream: async () => false,
        },
      })
    }

    test("pref=none skips push", async () => {
      const service = createServiceWithLookups({ notificationLevel: PrefNotificationLevels.NONE })

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/pref-none",
        ...registrationKeys(),
        deviceKey: "d",
      })

      await deliver(service, makePayload())
      expect(sendSpy).not.toHaveBeenCalled()
    })

    test("a recipient who is no longer a workspace member gets no push", async () => {
      await createRecentInactiveSession(testWorkspaceId, testUserId)
      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/removed-member",
        ...registrationKeys(),
        deviceKey: "d",
      })

      await deliver(createServiceWithLookups({ member: false }), makePayload())
      const removedSends = sendSpy.mock.calls.length
      await deliver(createServiceWithLookups(), makePayload())

      expect({ removedSends, memberSends: sendSpy.mock.calls.length }).toEqual({ removedSends: 0, memberSends: 1 })
    })

    test("pref=mentions, activityType=mention pushes", async () => {
      const service = createServiceWithLookups({
        notificationLevel: PrefNotificationLevels.MENTIONS,
      })

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/mentions-mention",
        ...registrationKeys(),
        deviceKey: "d",
      })
      await createRecentInactiveSession(testWorkspaceId, testUserId)

      await deliver(
        service,
        makePayload({
          activity: {
            ...makePayload().activity,
            activityType: ActivityTypes.MENTION,
          },
        })
      )

      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy.mock.calls[0][0]).toMatchObject({
        endpoint: "https://push.example.com/sub/mentions-mention",
      })
    })

    test("focused device with recent interaction → only pushes to that device", async () => {
      const service = createServiceWithLookups()

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/device-1",
        ...registrationKeys(),
        deviceKey: "device-1",
      })
      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/device-2",
        ...registrationKeys(),
        deviceKey: "device-2",
      })

      await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-2",
      })
      await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-1",
        focused: true,
        interacted: true,
      })

      await deliver(service, makePayload())

      expect(sendSpy).toHaveBeenCalledTimes(1)
      expect(sendSpy.mock.calls[0][0]).toMatchObject({
        endpoint: "https://push.example.com/sub/device-1",
      })
    })

    test("focused but idle (no recent interaction) → fans out to all active devices", async () => {
      const service = createServiceWithLookups()

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/device-1",
        ...registrationKeys(),
        deviceKey: "device-1",
      })
      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/device-2",
        ...registrationKeys(),
        deviceKey: "device-2",
      })

      await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-1",
        focused: true,
      })
      await UserSessionRepository.upsert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        deviceKey: "device-2",
      })

      await deliver(service, makePayload())

      expect(sendSpy).toHaveBeenCalledTimes(2)
      const calledEndpoints = sendSpy.mock.calls.map((c) => c[0].endpoint).sort()
      expect(calledEndpoints).toEqual([
        "https://push.example.com/sub/device-1",
        "https://push.example.com/sub/device-2",
      ])
    })

    test("no recent session on any device → sends session_expired to all and cleans up", async () => {
      const service = createServiceWithLookups()

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/expired-1",
        ...registrationKeys(),
        deviceKey: "device-1",
      })
      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/expired-2",
        ...registrationKeys(),
        deviceKey: "device-2",
      })
      await backdateSubscriptionRegistration("https://push.example.com/sub/expired-1", "60 days")
      await backdateSubscriptionRegistration("https://push.example.com/sub/expired-2", "60 days")

      await deliver(service, makePayload())

      expect(sendSpy).toHaveBeenCalledTimes(2)
      const payloads = sendSpy.mock.calls.map((c) => JSON.parse(c[1] as string))
      expect(payloads[0].data).toMatchObject({ action: "session_expired", workspaceId: testWorkspaceId })
      expect(payloads[1].data).toMatchObject({ action: "session_expired", workspaceId: testWorkspaceId })

      const remaining = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(remaining).toHaveLength(0)
    })

    test("mixed: one device has recent session, other expired → normal push to active, session_expired to expired", async () => {
      const service = createServiceWithLookups()

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/active-device",
        ...registrationKeys(),
        deviceKey: "device-1",
      })
      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/expired-device",
        ...registrationKeys(),
        deviceKey: "device-2",
      })

      await createRecentInactiveSession(testWorkspaceId, testUserId, "device-1")
      await backdateSubscriptionRegistration("https://push.example.com/sub/expired-device", "60 days")

      await deliver(service, makePayload())

      expect(sendSpy).toHaveBeenCalledTimes(2)
      const calls = sendSpy.mock.calls.map((c) => ({
        endpoint: (c[0] as { endpoint: string }).endpoint,
        payload: JSON.parse(c[1] as string),
      }))

      const activeCall = calls.find((c) => c.endpoint === "https://push.example.com/sub/active-device")
      const expiredCall = calls.find((c) => c.endpoint === "https://push.example.com/sub/expired-device")

      expect(activeCall).toBeDefined()
      expect(activeCall!.payload.data.action).toBeUndefined()
      expect(activeCall!.payload.data.activityType).toBe(ActivityTypes.MENTION)

      expect(expiredCall).toBeDefined()
      expect(expiredCall!.payload.data).toMatchObject({ action: "session_expired", workspaceId: testWorkspaceId })

      const remaining = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(remaining).toHaveLength(1)
      expect(remaining[0].deviceKey).toBe("device-1")
    })

    test("cross-workspace: device active in another workspace keeps subscription alive", async () => {
      const service = createServiceWithLookups()
      const otherWorkspaceId = "ws_other_workspace"

      await PushSubscriptionRepository.insert(pool, {
        workspaceId: testWorkspaceId,
        userId: testUserId,
        endpoint: "https://push.example.com/sub/cross-ws",
        ...registrationKeys(),
        deviceKey: "device-1",
      })
      await backdateSubscriptionRegistration("https://push.example.com/sub/cross-ws", "60 days")

      await UserSessionRepository.upsert(pool, {
        workspaceId: otherWorkspaceId,
        userId: "user_other_workspace_id",
        deviceKey: "device-1",
      })

      await deliver(service, makePayload())

      expect(sendSpy).toHaveBeenCalledTimes(1)
      const payload = JSON.parse(sendSpy.mock.calls[0][1] as string)
      expect(payload.data.action).toBeUndefined()
      expect(payload.data.activityType).toBe(ActivityTypes.MENTION)

      const subs = await PushSubscriptionRepository.findByUserId(pool, testWorkspaceId, testUserId)
      expect(subs).toHaveLength(1)
    })
  })

  describe("PushService.deliverTestPush", () => {
    function createService(telemetry = new PushTelemetry({ reporter: new DisabledAnalyticsReporter() })) {
      return new PushService({
        pool,
        telemetry,
        vapidConfig: {
          publicKey: "BM1RQ2UEVpAlbEgYOQ3bDrGAOrJGBmmh4_4UkmtGRzhi-5WPFmPuJbA6zv4kCp0iycvTaH6eveCXedCE0xSnZbk",
          privateKey: "eHUfakWGHrS4ft0HiSGyhTOBCQJ9VAKWl4XK53qsjMg",
          subject: "mailto:test@threa.app",
        },
        lookups: {
          isWorkspaceMember: async () => true,
          getUserPushPreferences: async () => pushPreferences(PrefNotificationLevels.ALL),
          isNotificationPaused: async () => false,
          isOutsideWorkingHours: async () => false,
          getStreamType: async () => StreamTypes.CHANNEL,
          getWorkosUserId: async () => null,
          resolveActivityPush: async () => ({ valid: false, reason: "gone" }),
          resolveFiredReminder: async () => null,
          isRewrapOutstanding: async () => false,
          findAnalyticsConsentGrant: async () => null,
          isE2eRootedStream: async () => false,
        },
      })
    }

    test("should issue receipt capabilities only to devices whose worker supports them, with analytics denied, sending each device once, and await a report unless the provider definitely refused", async () => {
      const reporter = new RecordingReporter()
      const telemetry = new PushTelemetry({ reporter })
      const service = createService(telemetry)
      const insertSub = (name: string, receiptVersion?: number) =>
        PushSubscriptionRepository.insert(pool, {
          workspaceId: testWorkspaceId,
          userId: testUserId,
          endpoint: `https://push.example.com/sub/receipt-${name}`,
          ...registrationKeys(),
          deviceKey: `d-${name}`,
          receiptVersion,
        })
      const supported = await insertSub("supported", 1)
      const legacy = await insertSub("legacy")
      const down = await insertSub("down", 1)
      const refused = await insertSub("refused", 1)
      sendSpy.mockImplementation(async (sub: any) => {
        if (sub.endpoint.endsWith("/receipt-down")) throw Object.assign(new Error("Unavailable"), { statusCode: 503 })
        if (sub.endpoint.endsWith("/receipt-refused"))
          throw Object.assign(new Error("Bad request"), { statusCode: 400 })
        return { statusCode: 201, body: "", headers: {} } as any
      })

      const result = await service.deliverTestPush(testWorkspaceId, testUserId)
      const payloadFor = (endpoint: string) => {
        const call = sendSpy.mock.calls.find((c) => (c[0] as { endpoint: string }).endpoint === endpoint)!
        return JSON.parse(call[1] as string) as { data: Record<string, unknown>; receipt?: { token: string } }
      }
      const tokenFor = (endpoint: string) => payloadFor(endpoint).receipt?.token ?? null
      const supportedToken = tokenFor(supported.endpoint)
      await service.recordReceipt({
        workspaceId: testWorkspaceId,
        token: supportedToken!,
        stage: "received",
        reason: null,
      })
      await service.recordReceipt({
        workspaceId: testWorkspaceId,
        token: tokenFor(down.endpoint)!,
        stage: "notification_created",
        reason: null,
      })
      const progress = await service.getTestProgress(testWorkspaceId, testUserId, result.testId)
      telemetry.flush()

      const receiptOf = (id: string) => progress.devices.find((d) => d.subscriptionId === id)?.receipt
      const envelopeOf = (endpoint: string) => {
        const { data, ...rest } = payloadFor(endpoint)
        return { dataKeys: Object.keys(data).sort(), envelopeKeys: Object.keys(rest).sort() }
      }
      expect({
        wire: { supported: envelopeOf(supported.endpoint), legacy: envelopeOf(legacy.endpoint) },
        sends: sendSpy.mock.calls.length,
        armed: {
          supported: supportedToken !== null,
          legacy: tokenFor(legacy.endpoint) !== null,
          down: tokenFor(down.endpoint) !== null,
          refused: tokenFor(refused.endpoint) !== null,
        },
        progress: result.progress,
        receipts: {
          supported: receiptOf(supported.id),
          legacy: receiptOf(legacy.id),
          down: receiptOf(down.id),
          refused: receiptOf(refused.id),
        },
      }).toEqual({
        wire: {
          supported: { dataKeys: ["kind", "sentAt", "workspaceId"], envelopeKeys: ["receipt"] },
          legacy: { dataKeys: ["kind", "sentAt", "workspaceId"], envelopeKeys: [] },
        },
        sends: 4,
        armed: { supported: true, legacy: false, down: true, refused: true },
        progress: { expiresAt: progress.expiresAt },
        receipts: {
          supported: { expected: true, stage: "received", reason: null },
          legacy: { expected: false, stage: null, reason: null },
          down: { expected: true, stage: "notification_created", reason: null },
          refused: { expected: false, stage: null, reason: null },
        },
      })
      const reported = JSON.stringify(reporter.events)
      const tokens = [supported, down, refused].map((sub) => tokenFor(sub.endpoint)!)
      const identifying = [
        testWorkspaceId,
        testUserId,
        result.testId,
        ...[supported, legacy, down, refused].flatMap((sub) => [sub.id, sub.endpoint, sub.deviceKey]),
        ...tokens,
        ...tokens.map((token) => createHash("sha256").update(token).digest("hex")),
      ]
      expect({
        receiptAggregates: reporter.events
          .filter((e) => e.event === PUSH_HEALTH_EVENTS.RECEIPTS)
          .map((e) => ({ result: e.properties?.result, count: e.properties?.count }))
          .sort((a, b) => String(a.result).localeCompare(String(b.result))),
        distinctIds: [...new Set(reporter.events.map((e) => e.distinctId))],
        leaks: identifying.filter((v) => reported.includes(v)),
      }).toEqual({
        receiptAggregates: [
          { result: "issued", count: 3 },
          { result: "recorded", count: 2 },
        ],
        distinctIds: ["service:push"],
        leaks: [],
      })
    })
  })
})
