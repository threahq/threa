import { act, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BotTraits } from "@threahq/types"
import { db, type CachedBot } from "@/db"
import { useDraftScratchpads } from "./use-draft-scratchpads"
import { useShareTarget } from "./use-share-target"

const WS = "ws_1"
const ME = "member_1"

function bot(id: string, overrides: Partial<CachedBot> = {}): CachedBot {
  return {
    id,
    workspaceId: WS,
    type: "personal",
    ownerUserId: ME,
    traits: [BotTraits.ACTIVE_SCRATCHPAD],
    slug: id,
    name: id,
    description: null,
    avatarEmoji: null,
    avatarUrl: null,
    archivedAt: null,
    createdAt: "2026-03-01T10:00:00Z",
    updatedAt: "2026-03-01T10:00:00Z",
    _cachedAt: 1,
    ...overrides,
  }
}

async function seedPreferences(
  defaultAgentBotId: string | null,
  lastAgentBotId: string | null,
  defaultAgentModel: string | null = null
) {
  await db.userPreferences.put({
    id: WS,
    workspaceId: WS,
    userId: ME,
    theme: "system",
    sendMode: "enter",
    defaultAgentBotId,
    defaultAgentModel,
    lastAgentBotId,
    _cachedAt: 1,
  })
}

async function createDraft(companionMode?: "on" | "off") {
  const { result } = renderHook(() => useDraftScratchpads(WS))
  let id = ""
  await act(async () => {
    id = await result.current.createScratchpad(companionMode)
  })
  const draft = await db.draftScratchpads.get(id)
  return { companionMode: draft?.companionMode, agentBotId: draft?.agentBotId, agentModel: draft?.agentModel }
}

describe("useDraftScratchpads createScratchpad", () => {
  beforeEach(async () => {
    await Promise.all([db.userPreferences.clear(), db.bots.clear(), db.draftScratchpads.clear()])
    await db.bots.bulkPut([
      bot("bot_default"),
      bot("bot_last"),
      bot("bot_archived", { archivedAt: "2026-03-02T10:00:00Z" }),
      bot("bot_theirs", { ownerUserId: "member_2" }),
    ])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should start a new scratchpad with the Settings default bot when it is still eligible", async () => {
    await seedPreferences("bot_default", "bot_last")

    expect(await createDraft("on")).toEqual({ companionMode: "off", agentBotId: "bot_default" })
  })

  it("should start a new scratchpad with the Settings default model when the Settings default bot seeds it", async () => {
    await seedPreferences("bot_default", "bot_last", "opus")

    expect(await createDraft("on")).toEqual({ companionMode: "off", agentBotId: "bot_default", agentModel: "opus" })
  })

  it("should start a scratchpad seeded from the last pick with no model", async () => {
    await seedPreferences("bot_archived", "bot_last", "opus")

    expect(await createDraft("on")).toEqual({ companionMode: "off", agentBotId: "bot_last", agentModel: undefined })
  })

  it("should fall through an archived default bot to the last picked bot", async () => {
    await seedPreferences("bot_archived", "bot_last")

    expect(await createDraft("on")).toEqual({ companionMode: "off", agentBotId: "bot_last" })
  })

  it("should fall through to the companion when neither the default nor the last pick is eligible", async () => {
    await seedPreferences("bot_archived", "bot_theirs")

    expect(await createDraft("on")).toEqual({ companionMode: "on", agentBotId: undefined })
  })

  it("should start with the companion when no preferences are stored", async () => {
    expect(await createDraft()).toEqual({ companionMode: "on", agentBotId: undefined })
  })

  it("should still create the scratchpad with the companion when reading the default agent fails", async () => {
    await seedPreferences("bot_default", "bot_last")
    vi.spyOn(console, "error").mockImplementation(() => {})
    vi.spyOn(db.userPreferences, "get").mockRejectedValueOnce(new Error("IDB read failed"))

    expect(await createDraft("on")).toEqual({ companionMode: "on", agentBotId: undefined })
  })

  it("should seed a shared-content scratchpad with the default bot like any new scratchpad", async () => {
    await seedPreferences("bot_default", "bot_last")
    const { result } = renderHook(() => useShareTarget())

    const { draftId } = await result.current.createShareDraft(WS, { title: null, text: "hi", url: null, files: [] })
    const draft = await db.draftScratchpads.get(draftId)

    expect({ companionMode: draft?.companionMode, agentBotId: draft?.agentBotId }).toEqual({
      companionMode: "off",
      agentBotId: "bot_default",
    })
  })

  it("should start a quiet scratchpad with no agent even when a default bot is set", async () => {
    await seedPreferences("bot_default", "bot_last")

    expect(await createDraft("off")).toEqual({ companionMode: "off", agentBotId: undefined })
  })
})
