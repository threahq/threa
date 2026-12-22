import { afterEach, describe, expect, mock, setSystemTime, spyOn, test } from "bun:test"
import { createHash } from "crypto"
import type { Pool } from "pg"
import { BOT_KEY_PREFIX } from "@threahq/types"
import { BotApiKeyService } from "./bot-api-key-service"
import { BotApiKeyRepository, type BotApiKeyRow } from "./bot-api-key-repository"

afterEach(() => {
  mock.restore()
  setSystemTime()
})

function keyRow(overrides: Partial<BotApiKeyRow>): BotApiKeyRow {
  return {
    id: "bak_other",
    workspaceId: "ws_other",
    botId: "bot_other",
    name: "key",
    keyHash: "00".repeat(32),
    keyPrefix: "abcdefgh",
    scopes: ["messages:read"],
    apiVersion: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    createdAt: new Date("2026-10-01T00:00:00Z"),
    ...overrides,
  }
}

const liveMintingKeys = { isMintingKeyLive: async () => true }

describe("BotApiKeyService scopes", () => {
  test("should reject workspace:admin on a bot key", async () => {
    await expect(
      new BotApiKeyService({} as Pool, liveMintingKeys).createKey({
        workspaceId: "ws_1",
        botId: "bot_1",
        name: "automation",
        scopes: ["workspace:admin"],
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        apiVersion: null,
        callingKey: null,
      })
    ).rejects.toMatchObject({ status: 400, code: "INVALID_SCOPE" })
  })

  test("should reject a bot key with a scope the user key minting it does not hold", async () => {
    await expect(
      new BotApiKeyService({} as Pool, liveMintingKeys).createKey({
        workspaceId: "ws_1",
        botId: "bot_1",
        name: "automation",
        scopes: ["messages:read", "messages:write"],
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        apiVersion: null,
        callingKey: { id: "uak_1", scopes: new Set(["messages:read", "bots:manage"]), expiresAt: null },
      })
    ).rejects.toMatchObject({ status: 403, code: "SCOPE_NOT_HELD" })
  })
})

describe("BotApiKeyService.validateKey", () => {
  test("should touch last_used_at in the matched key's workspace when another workspace's key shares the prefix", async () => {
    const value = `${BOT_KEY_PREFIX}abcdefgh-secret`
    const matched = keyRow({
      id: "bak_matched",
      workspaceId: "ws_matched",
      botId: "bot_matched",
      keyHash: createHash("sha256").update(value).digest("hex"),
    })
    spyOn(BotApiKeyRepository, "findActiveByPrefix").mockResolvedValue([
      { ...keyRow({}), botOwnerUserId: null, createdByKeyId: null },
      { ...matched, botOwnerUserId: null, createdByKeyId: null },
    ])
    const touch = spyOn(BotApiKeyRepository, "touchLastUsed").mockResolvedValue(undefined)
    const pool = {} as Pool

    const validated = await new BotApiKeyService(pool, liveMintingKeys).validateKey(value)

    expect({ id: validated?.id, workspaceId: validated?.workspaceId, botId: validated?.botId }).toEqual({
      id: "bak_matched",
      workspaceId: "ws_matched",
      botId: "bot_matched",
    })
    expect(touch.mock.calls).toEqual([[pool, "ws_matched", "bak_matched"]])
  })

  test("should coalesce repeated last_used_at updates for the same key within a minute", async () => {
    setSystemTime(new Date("2026-12-22T12:00:00Z"))
    const value = `${BOT_KEY_PREFIX}abcdefgh-secret`
    const matched = keyRow({
      id: "bak_matched",
      workspaceId: "ws_matched",
      botId: "bot_matched",
      keyHash: createHash("sha256").update(value).digest("hex"),
    })
    spyOn(BotApiKeyRepository, "findActiveByPrefix").mockResolvedValue([
      { ...matched, botOwnerUserId: null, createdByKeyId: null },
    ])
    const touch = spyOn(BotApiKeyRepository, "touchLastUsed").mockResolvedValue(undefined)
    const service = new BotApiKeyService({} as Pool, liveMintingKeys)

    await service.validateKey(value)
    await service.validateKey(value)
    expect(touch).toHaveBeenCalledTimes(1)

    setSystemTime(new Date("2026-12-22T12:01:00Z"))
    await service.validateKey(value)
    expect(touch).toHaveBeenCalledTimes(2)
  })

  test("should reject a key-minted bot key once its minting key is no longer live", async () => {
    const value = `${BOT_KEY_PREFIX}abcdefgh-secret`
    const minted = keyRow({ keyHash: createHash("sha256").update(value).digest("hex") })
    spyOn(BotApiKeyRepository, "findActiveByPrefix").mockResolvedValue([
      { ...minted, botOwnerUserId: null, createdByKeyId: "uak_parent" },
    ])
    const checked: string[] = []
    const deadMintingKeys = {
      isMintingKeyLive: async (_workspaceId: string, keyId: string) => {
        checked.push(keyId)
        return false
      },
    }

    const validated = await new BotApiKeyService({} as Pool, deadMintingKeys).validateKey(value)

    expect({ validated, checked }).toEqual({ validated: null, checked: ["uak_parent"] })
  })
})
