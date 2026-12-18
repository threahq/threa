import { describe, expect, test, spyOn, afterEach, mock } from "bun:test"
import type { Pool } from "pg"
import { UserRepository } from "../workspaces"
import { UserPreferencesService } from "../user-preferences"
import { AISpendDeniedError, createModelRegistry, type SpendGate } from "@threahq/agent-runtime"
import { logger } from "../../lib/logger"
import { VoiceTranscriptionService, type VoiceTranscriptionServiceDeps } from "./service"
import { VoiceSessionRepository, type VoiceSessionRow } from "./repository"
import { voiceConfig } from "./config"
import { DEFAULT_USER_PREFERENCES, type UserPreferences } from "@threahq/types"

const pool = {
  connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release: () => {} }),
} as unknown as Pool

const userPreferencesService = new UserPreferencesService(pool)

const registry = createModelRegistry()
function voiceRegistry(audioPricePerHour: number | undefined): VoiceTranscriptionServiceDeps["modelRegistry"] {
  return {
    modelIdOf: (ref) => registry.modelIdOf(ref),
    getRoutes: (modelId) => registry.getRoutes(modelId),
    supportsAudioInput: (modelId) => registry.supportsAudioInput(modelId),
    getAudioPricePerHour: () => audioPricePerHour,
  }
}

function makePrefs(overrides: Partial<UserPreferences> = {}): UserPreferences {
  return {
    workspaceId: "ws_1",
    userId: "user_1",
    ...DEFAULT_USER_PREFERENCES,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

function makeRow(overrides: Partial<VoiceSessionRow> = {}): VoiceSessionRow {
  return {
    id: "voicesess_1",
    workspaceId: "ws_1",
    userId: "user_1",
    model: "elevenlabs/scribe-v2-realtime",
    provider: "elevenlabs",
    region: "us",
    language: null,
    status: "active",
    totalAudioMs: 0,
    createdAt: new Date(),
    finishedAt: null,
    expiresAt: new Date(Date.now() + 60_000),
    ...overrides,
  }
}

const allowAll: SpendGate = { admit: async () => ({ allowed: true }) }

function makeService(overrides: Partial<VoiceTranscriptionServiceDeps> = {}) {
  return new VoiceTranscriptionService({
    pool,
    userPreferencesService,
    spendGate: allowAll,
    costService: { recordUsageInTransaction: async () => {} },
    modelRegistry: voiceRegistry(0.39),
    ...overrides,
  })
}

afterEach(() => {
  ;(VoiceSessionRepository.insert as ReturnType<typeof spyOn>)?.mockRestore?.()
  ;(VoiceSessionRepository.findOwned as ReturnType<typeof spyOn>)?.mockRestore?.()
  ;(VoiceSessionRepository.finalizeOwned as ReturnType<typeof spyOn>)?.mockRestore?.()
  ;(VoiceSessionRepository.expireStale as ReturnType<typeof spyOn>)?.mockRestore?.()
  ;(UserRepository.findByWorkosUserIdInWorkspace as ReturnType<typeof spyOn>)?.mockRestore?.()
  ;(userPreferencesService.getPreferences as ReturnType<typeof spyOn>)?.mockRestore?.()
})

describe("VoiceTranscriptionService.createSession", () => {
  test("falls back to the configured default when neither the caller nor the user pref names a model", async () => {
    const insert = spyOn(VoiceSessionRepository, "insert").mockResolvedValue(makeRow())
    spyOn(userPreferencesService, "getPreferences").mockResolvedValue(makePrefs())
    const service = makeService()

    const before = Date.now()
    await service.createSession({ workspaceId: "ws_1", userId: "user_1" })

    expect(insert).toHaveBeenCalledTimes(1)
    const arg = insert.mock.calls[0][1]
    expect(arg).toMatchObject({ model: voiceConfig.defaultModel, provider: "elevenlabs", region: "us", language: null })
    expect(arg.expiresAt.getTime()).toBeGreaterThanOrEqual(before + voiceConfig.maxSessionMs)
  })

  test("uses the user's voiceTranscriptionModel preference when the caller does not pass one", async () => {
    const insert = spyOn(VoiceSessionRepository, "insert").mockResolvedValue(makeRow({ model: "deepgram/nova-3" }))
    spyOn(userPreferencesService, "getPreferences").mockResolvedValue(
      makePrefs({ voiceTranscriptionModel: "deepgram/nova-3" })
    )
    const service = makeService()

    await service.createSession({ workspaceId: "ws_1", userId: "user_1" })

    const arg = insert.mock.calls[0][1]
    expect(arg.model).toBe("deepgram/nova-3")
    expect(arg.provider).toBe("deepgram")
  })

  test("an explicit model wins over the user preference and skips the prefs lookup", async () => {
    const insert = spyOn(VoiceSessionRepository, "insert").mockResolvedValue(makeRow())
    const getPrefs = spyOn(userPreferencesService, "getPreferences")
    const service = makeService()

    await service.createSession({ workspaceId: "ws_1", userId: "user_1", model: "deepgram/nova-3", language: "en" })

    expect(insert.mock.calls[0][1]).toMatchObject({ model: "deepgram/nova-3", provider: "deepgram", language: "en" })
    expect(getPrefs).not.toHaveBeenCalled()
  })
})

describe("VoiceTranscriptionService.getRelaySession", () => {
  const params = { workspaceId: "ws_1", workosUserId: "workos_1", sessionId: "voicesess_1" }

  function mockUser() {
    spyOn(UserRepository, "findByWorkosUserIdInWorkspace").mockResolvedValue({ id: "user_1" } as never)
  }

  test("throws 403 when the WorkOS user is not a member of the workspace", async () => {
    spyOn(UserRepository, "findByWorkosUserIdInWorkspace").mockResolvedValue(null)
    const findOwned = spyOn(VoiceSessionRepository, "findOwned")
    const service = makeService()
    await expect(service.getRelaySession(params)).rejects.toMatchObject({
      status: 403,
      code: "VOICE_NOT_AUTHORIZED",
    })
    expect(findOwned).not.toHaveBeenCalled()
  })

  test("throws 409 when not active", async () => {
    mockUser()
    spyOn(VoiceSessionRepository, "findOwned").mockResolvedValue(makeRow({ status: "finished" }))
    const service = makeService()
    await expect(service.getRelaySession(params)).rejects.toMatchObject({
      status: 409,
      code: "VOICE_SESSION_NOT_ACTIVE",
    })
  })

  test("should throw AISpendDeniedError when the spend gate denies the transcription", async () => {
    mockUser()
    spyOn(VoiceSessionRepository, "findOwned").mockResolvedValue(makeRow())
    const admit = mock(async () => ({ allowed: false as const, reason: "operator_disabled" as const }))
    const service = makeService({ spendGate: { admit } })
    const error = await service.getRelaySession(params).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AISpendDeniedError)
    expect(error).toMatchObject({
      workspaceId: "ws_1",
      userId: "user_1",
      functionId: "voice-transcription-realtime",
      reason: "operator_disabled",
    })
  })
})

describe("VoiceTranscriptionService finalize paths", () => {
  const params = { workspaceId: "ws_1", userId: "user_1", sessionId: "voicesess_1", totalAudioMs: 1234 }

  test("should log and skip cost recording when the model has no audio price", async () => {
    spyOn(VoiceSessionRepository, "finalizeOwned").mockResolvedValue("ok")
    spyOn(VoiceSessionRepository, "findOwned").mockResolvedValue(makeRow())
    const loggerError = spyOn(logger, "error").mockImplementation(() => {})
    const recordUsageInTransaction = mock(async () => {})
    const service = makeService({
      costService: { recordUsageInTransaction },
      modelRegistry: voiceRegistry(undefined),
    })
    await service.finishSession(params)
    expect(recordUsageInTransaction).not.toHaveBeenCalled()
    expect(loggerError).toHaveBeenCalledTimes(1)
    loggerError.mockRestore()
  })

  test("treats already_final as an idempotent no-op", async () => {
    spyOn(VoiceSessionRepository, "finalizeOwned").mockResolvedValue("already_final")
    const service = makeService()
    await expect(service.finishSession(params)).resolves.toBeUndefined()
  })

  test("should not record cost when finalize returns already_final", async () => {
    spyOn(VoiceSessionRepository, "finalizeOwned").mockResolvedValue("already_final")
    spyOn(VoiceSessionRepository, "findOwned").mockResolvedValue(makeRow({ status: "finished" }))
    const recordUsageInTransaction = mock(async () => {})
    const service = makeService({ costService: { recordUsageInTransaction } })
    await service.finishSession(params)
    expect(recordUsageInTransaction).not.toHaveBeenCalled()
  })
})

describe("VoiceTranscriptionService.expireStaleSessions", () => {
  test("should sweep only sessions past the grace window so a finishing gateway records its cost", async () => {
    const expireStale = spyOn(VoiceSessionRepository, "expireStale").mockResolvedValue(3)
    const service = makeService()
    const now = new Date("2026-09-17T12:00:00.000Z")

    expect(await service.expireStaleSessions(now)).toBe(3)

    expect(expireStale.mock.calls[0]).toEqual([pool, new Date(now.getTime() - voiceConfig.expirySweepGraceMs)])
  })
})
