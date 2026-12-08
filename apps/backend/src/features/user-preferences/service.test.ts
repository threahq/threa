import { afterEach, describe, expect, it, mock, spyOn } from "bun:test"
import type { PoolClient } from "pg"
import { UserPreferencesService } from "./service"
import { UserPreferencesRepository } from "./repository"
import { OutboxRepository } from "../../lib/outbox"
import { UserDeviceContextRepository } from "../device-context"
import { PersonaRepository } from "../agents"
import * as dbModule from "../../db"

const WORKSPACE_ID = "ws_1"
const USER_ID = "usr_1"

function setupTransaction() {
  spyOn(dbModule, "withTransaction").mockImplementation(async (_pool: any, fn: any) => fn({} as PoolClient))
}

describe("UserPreferencesService.updatePreferences defaultCompanionPersonaId", () => {
  afterEach(() => mock.restore())

  it("rejects an archived persona id with a 400", async () => {
    spyOn(PersonaRepository, "findById").mockResolvedValue({ status: "archived" } as any)
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const service = new UserPreferencesService({} as any)

    await expect(
      service.updatePreferences(WORKSPACE_ID, USER_ID, { defaultCompanionPersonaId: "persona_x" })
    ).rejects.toMatchObject({ status: 400, code: "PERSONA_NOT_AVAILABLE" })
    expect(bulkSet).not.toHaveBeenCalled()
  })

  it("clears the override on null without a persona lookup", async () => {
    setupTransaction()
    const findById = spyOn(PersonaRepository, "findById").mockResolvedValue({ status: "active" } as any)
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const bulkDelete = spyOn(UserPreferencesRepository, "bulkDeleteOverrides").mockResolvedValue(undefined as any)
    spyOn(UserPreferencesRepository, "findOverrides").mockResolvedValue([])
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const service = new UserPreferencesService({} as any)

    await service.updatePreferences(WORKSPACE_ID, USER_ID, { defaultCompanionPersonaId: null })

    // null equals the default, so it is a delete, not a store — and no lookup runs.
    expect(findById).not.toHaveBeenCalled()
    expect(bulkDelete).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, ["defaultCompanionPersonaId"])
    expect(bulkSet).not.toHaveBeenCalled()
  })
})

describe("UserPreferencesService.updatePreferences analyticsConsent", () => {
  afterEach(() => mock.restore())

  it("should clear the session replay opt-in when consent is denied", async () => {
    setupTransaction()
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const bulkDelete = spyOn(UserPreferencesRepository, "bulkDeleteOverrides").mockResolvedValue(undefined as any)
    spyOn(UserPreferencesRepository, "findOverrides").mockResolvedValue([{ key: "analyticsConsent", value: "denied" }])
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const service = new UserPreferencesService({} as any)

    const prefs = await service.updatePreferences(WORKSPACE_ID, USER_ID, { analyticsConsent: "denied" })

    expect(bulkSet).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, [{ key: "analyticsConsent", value: "denied" }])
    expect(bulkDelete).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, ["sessionReplayOptIn"])
    expect(prefs.sessionReplayOptIn).toBe(false)
  })

  it("should refuse a replay opt-in sent alongside a consent withdrawal", async () => {
    setupTransaction()
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const bulkDelete = spyOn(UserPreferencesRepository, "bulkDeleteOverrides").mockResolvedValue(undefined as any)
    spyOn(UserPreferencesRepository, "findOverrides").mockResolvedValue([{ key: "analyticsConsent", value: "denied" }])
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const service = new UserPreferencesService({} as any)

    const prefs = await service.updatePreferences(WORKSPACE_ID, USER_ID, {
      analyticsConsent: "denied",
      sessionReplayOptIn: true,
    })

    expect(bulkSet).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, [{ key: "analyticsConsent", value: "denied" }])
    expect(bulkDelete).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, ["sessionReplayOptIn"])
    expect(prefs.sessionReplayOptIn).toBe(false)
  })
})

describe("UserPreferencesService.updatePreferences board ledger settings", () => {
  afterEach(() => mock.restore())

  it("stores non-default ledger settings and deletes ones back at their default", async () => {
    setupTransaction()
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const bulkDelete = spyOn(UserPreferencesRepository, "bulkDeleteOverrides").mockResolvedValue(undefined as any)
    spyOn(UserPreferencesRepository, "findOverrides").mockResolvedValue([
      { key: "boardFullTailCount", value: 3 },
      { key: "boardLedgerRows", value: 40 },
      { key: "boardLeadLineLength", value: 200 },
      { key: "boardMassBadge", value: "off" },
    ])
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const service = new UserPreferencesService({} as any)

    const prefs = await service.updatePreferences(WORKSPACE_ID, USER_ID, {
      boardFullTailCount: 3,
      boardLedgerRows: 40,
      boardLeadLineLength: 200,
      boardMassBadge: "off",
    })

    expect(bulkSet).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, [
      { key: "boardFullTailCount", value: 3 },
      { key: "boardLedgerRows", value: 40 },
      { key: "boardLeadLineLength", value: 200 },
      { key: "boardMassBadge", value: "off" },
    ])
    expect(bulkDelete).not.toHaveBeenCalled()
    expect({
      boardFullTailCount: prefs.boardFullTailCount,
      boardLedgerRows: prefs.boardLedgerRows,
      boardLeadLineLength: prefs.boardLeadLineLength,
      boardMassBadge: prefs.boardMassBadge,
    }).toEqual({
      boardFullTailCount: 3,
      boardLedgerRows: 40,
      boardLeadLineLength: 200,
      boardMassBadge: "off",
    })
  })
})

describe("UserPreferencesService.updatePreferences pushQuickReaction", () => {
  afterEach(() => mock.restore())

  it("rejects an emoji the reactions endpoint would refuse, before touching the database", async () => {
    setupTransaction()
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const service = new UserPreferencesService({} as any)

    await expect(
      service.updatePreferences(WORKSPACE_ID, USER_ID, { pushQuickReaction: "not an emoji" })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_EMOJI" })
    expect(bulkSet).not.toHaveBeenCalled()
  })
})

describe("UserPreferencesService.updatePreferences shareDeviceWithAgents", () => {
  afterEach(() => mock.restore())

  function setup() {
    setupTransaction()
    const bulkSet = spyOn(UserPreferencesRepository, "bulkSetOverrides").mockResolvedValue(undefined as any)
    const bulkDelete = spyOn(UserPreferencesRepository, "bulkDeleteOverrides").mockResolvedValue(undefined as any)
    spyOn(UserPreferencesRepository, "findOverrides").mockResolvedValue([])
    spyOn(OutboxRepository, "insert").mockResolvedValue({} as any)
    const lockUser = spyOn(UserDeviceContextRepository, "lockUser").mockResolvedValue(undefined)
    const deleteDevice = spyOn(UserDeviceContextRepository, "delete").mockResolvedValue(undefined)
    return { bulkSet, bulkDelete, lockUser, deleteDevice, service: new UserPreferencesService({} as any) }
  }

  it("deletes the stored device in the same transaction when sharing is turned off", async () => {
    const { bulkSet, lockUser, deleteDevice, service } = setup()

    await service.updatePreferences(WORKSPACE_ID, USER_ID, { shareDeviceWithAgents: false })

    expect(lockUser).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID)
    expect(bulkSet).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID, [{ key: "shareDeviceWithAgents", value: false }])
    expect(deleteDevice).toHaveBeenCalledWith({}, WORKSPACE_ID, USER_ID)
    const order = [lockUser, bulkSet, deleteDevice].map((spy) => spy.mock.invocationCallOrder[0])
    expect(order).toEqual([...order].sort((a, b) => a! - b!))
  })
})
