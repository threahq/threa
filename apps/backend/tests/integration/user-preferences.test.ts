import { describe, test, expect, beforeAll, afterAll, beforeEach } from "bun:test"
import { Pool } from "pg"
import { UserPreferencesService, UserPreferencesRepository } from "../../src/features/user-preferences"
import { workspaceId, userId } from "../../src/lib/id"
import { setupTestDatabase } from "./setup"
import { ANALYTICS_CONSENT_GRANTED, ANALYTICS_CONSENT_KEY } from "@threahq/types"

describe("User Preferences - Sparse Override Pattern", () => {
  let pool: Pool
  let service: UserPreferencesService
  let testWorkspaceId: string
  let testUserId: string

  beforeAll(async () => {
    pool = await setupTestDatabase()
    service = new UserPreferencesService(pool)
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    // Clean up and generate fresh IDs
    await pool.query("DELETE FROM user_preference_overrides")
    await pool.query("DELETE FROM outbox")
    testWorkspaceId = workspaceId()
    testUserId = userId()
  })

  test("should round trip preview modes, counts and overrides through sparse storage and outbox", async () => {
    await service.updatePreferences(testWorkspaceId, testUserId, { linkPreviewDefault: "collapsed" })
    expect(await service.getPreferences(testWorkspaceId, testUserId)).toMatchObject({
      linkPreviewDefault: "collapsed",
      linkPreviewOpenCount: 3,
      linkPreviewTypeOverrides: {},
    })
    const updates = {
      linkPreviewDefault: "open" as const,
      linkPreviewOpenCount: "all" as const,
      linkPreviewTypeOverrides: { image: 0, website: 12 },
    }
    await service.updatePreferences(testWorkspaceId, testUserId, updates)
    expect(await service.getPreferences(testWorkspaceId, testUserId)).toMatchObject(updates)
    const events = await pool.query("SELECT payload FROM outbox WHERE event_type = $1", ["user_preferences:updated"])
    expect(events.rows.map((row) => row.payload)).toContainEqual(
      expect.objectContaining({ preferences: expect.objectContaining(updates) })
    )
    await service.updatePreferences(testWorkspaceId, testUserId, {
      linkPreviewOpenCount: 3,
      linkPreviewTypeOverrides: {},
    })
    expect(await UserPreferencesRepository.findOverrides(pool, testWorkspaceId, testUserId)).toEqual([])
  })

  describe("updatePreferences - sparse storage", () => {
    test("should delete override when value reverts to default", async () => {
      // First set to non-default
      await service.updatePreferences(testWorkspaceId, testUserId, {
        theme: "dark",
      })

      let overrides = await UserPreferencesRepository.findOverrides(pool, testWorkspaceId, testUserId)
      expect(overrides).toHaveLength(1)

      // Revert to default
      await service.updatePreferences(testWorkspaceId, testUserId, {
        theme: "system",
      })

      overrides = await UserPreferencesRepository.findOverrides(pool, testWorkspaceId, testUserId)
      expect(overrides).toHaveLength(0)
    })

    test("should reject a default companion persona id that is not an active workspace persona", async () => {
      await expect(
        service.updatePreferences(testWorkspaceId, testUserId, {
          defaultCompanionPersonaId: "persona_does_not_exist",
        })
      ).rejects.toMatchObject({ status: 400, code: "PERSONA_NOT_AVAILABLE" })

      // Nothing was stored on the rejected write.
      expect(await UserPreferencesRepository.findOverrides(pool, testWorkspaceId, testUserId)).toHaveLength(0)
    })
  })

  describe("keyboard shortcuts", () => {
    test("should delete omitted keyboard shortcut overrides when updating the map", async () => {
      await service.updatePreferences(testWorkspaceId, testUserId, {
        keyboardShortcuts: {
          openQuickSwitcher: "mod+p",
          openSearch: "mod+shift+f",
        },
      })

      await service.updatePreferences(testWorkspaceId, testUserId, {
        keyboardShortcuts: {
          openSearch: "mod+shift+s",
        },
      })

      const overrides = await UserPreferencesRepository.findOverrides(pool, testWorkspaceId, testUserId)

      expect(overrides).toEqual([{ key: "keyboardShortcuts.openSearch", value: "mod+shift+s" }])

      const prefs = await service.getPreferences(testWorkspaceId, testUserId)
      expect(prefs.keyboardShortcuts).toEqual({
        openSearch: "mod+shift+s",
      })
    })
  })

  describe("analytics consent grant", () => {
    const grant = () => service.findAnalyticsConsentGrant(pool, testWorkspaceId, testUserId)
    const setConsent = (analyticsConsent: "granted" | "denied" | "unset") =>
      service.updatePreferences(testWorkspaceId, testUserId, { analyticsConsent })

    test("should keep one grant across no-op and unrelated writes, and hand out a new one after any withdrawal, reset or delete", async () => {
      const seen: Record<string, string | null> = {}
      await setConsent("granted")
      seen.granted = await grant()
      await setConsent("granted")
      seen.regrantedNoOp = await grant()
      await UserPreferencesRepository.setOverride(
        pool,
        testWorkspaceId,
        testUserId,
        ANALYTICS_CONSENT_KEY,
        ANALYTICS_CONSENT_GRANTED
      )
      seen.setOverrideNoOp = await grant()
      await UserPreferencesRepository.bulkSetOverrides(pool, testWorkspaceId, testUserId, [
        { key: ANALYTICS_CONSENT_KEY, value: ANALYTICS_CONSENT_GRANTED },
        { key: "theme", value: "dark" },
      ])
      seen.bulkNoOp = await grant()
      await service.updatePreferences(testWorkspaceId, testUserId, { theme: "light" })
      seen.unrelatedWrite = await grant()

      await setConsent("denied")
      seen.denied = await grant()
      await setConsent("granted")
      seen.afterDenied = await grant()
      await setConsent("unset")
      seen.unset = await grant()
      await setConsent("granted")
      seen.afterUnset = await grant()
      await UserPreferencesRepository.bulkDeleteOverrides(pool, testWorkspaceId, testUserId, [ANALYTICS_CONSENT_KEY])
      await UserPreferencesRepository.setOverride(
        pool,
        testWorkspaceId,
        testUserId,
        ANALYTICS_CONSENT_KEY,
        ANALYTICS_CONSENT_GRANTED
      )
      seen.afterDelete = await grant()
      await UserPreferencesRepository.bulkDeleteOverrides(pool, testWorkspaceId, testUserId, [
        ANALYTICS_CONSENT_KEY,
        "theme",
      ])
      seen.reset = await grant()
      await UserPreferencesRepository.bulkSetOverrides(pool, testWorkspaceId, testUserId, [
        { key: ANALYTICS_CONSENT_KEY, value: ANALYTICS_CONSENT_GRANTED },
      ])
      seen.afterReset = await grant()

      const grants = [seen.granted, seen.afterDenied, seen.afterUnset, seen.afterDelete, seen.afterReset]
      expect({
        seen,
        distinctGrants: new Set(grants).size,
        increasing: grants.every((g, i) => i === 0 || BigInt(g!) > BigInt(grants[i - 1]!)),
      }).toEqual({
        seen: {
          granted: expect.any(String),
          regrantedNoOp: seen.granted,
          setOverrideNoOp: seen.granted,
          bulkNoOp: seen.granted,
          unrelatedWrite: seen.granted,
          denied: null,
          afterDenied: expect.any(String),
          unset: null,
          afterUnset: expect.any(String),
          afterDelete: expect.any(String),
          reset: null,
          afterReset: expect.any(String),
        },
        distinctGrants: 5,
        increasing: true,
      })
    })
  })
})
