import { useCallback } from "react"
import { db, type DraftScratchpad, type PendingStreamCreation, type ThreaDatabase } from "@/db"
import {
  deleteDraftScratchpadFromCache,
  upsertDraftScratchpadInCache,
  useDraftScratchpadsFromStore,
} from "@/stores/draft-store"
import { purgeScopeDrafts } from "./use-draft-message"
import { CompanionModes, type CompanionMode, type UserPreferences } from "@threahq/types"
import { isEligibleAgentBot } from "./use-active-bot-presence"

export function generateDraftId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `draft_${timestamp}${random}`
}

export function draftAgentCreation(
  draft: Pick<DraftScratchpad, "companionMode" | "companionPersonaId" | "agentBotId">
): Pick<PendingStreamCreation, "companionMode" | "companionPersonaId" | "agentBotId"> {
  return {
    companionMode: draft.agentBotId ? CompanionModes.OFF : draft.companionMode,
    companionPersonaId: draft.companionPersonaId,
    agentBotId: draft.agentBotId,
  }
}

async function newScratchpadAgentBotId(database: ThreaDatabase, workspaceId: string): Promise<string | null> {
  const preferences = (await database.userPreferences.get(workspaceId)) as UserPreferences | undefined
  if (!preferences) return null
  const { userId, defaultAgentBotId, lastAgentBotId } = preferences
  for (const botId of [defaultAgentBotId, lastAgentBotId]) {
    const bot = botId ? await database.bots.get(botId) : undefined
    if (bot && isEligibleAgentBot(bot, userId)) return bot.id
  }
  return null
}

export async function newScratchpadAgent(
  database: ThreaDatabase,
  workspaceId: string,
  companionMode: CompanionMode
): Promise<Pick<DraftScratchpad, "companionMode" | "agentBotId">> {
  if (companionMode !== CompanionModes.ON) return { companionMode }
  const agentBotId = await newScratchpadAgentBotId(database, workspaceId).catch((error: unknown) => {
    console.error("Failed to read the default agent for a new scratchpad", error)
    return null
  })
  return agentBotId ? { companionMode: CompanionModes.OFF, agentBotId } : { companionMode }
}

export function useDraftScratchpads(workspaceId: string) {
  const scratchpads = useDraftScratchpadsFromStore(workspaceId)

  const createScratchpad = useCallback(
    async (companionMode: CompanionMode = "on"): Promise<string> => {
      const id = generateDraftId()
      const scratchpad: DraftScratchpad = {
        id,
        workspaceId,
        displayName: null,
        ...(await newScratchpadAgent(db, workspaceId, companionMode)),
        createdAt: Date.now(),
      }
      await db.draftScratchpads.add(scratchpad)
      upsertDraftScratchpadInCache(workspaceId, scratchpad)
      return id
    },
    [workspaceId]
  )

  const updateScratchpad = useCallback(
    async (
      id: string,
      data: Partial<
        Pick<
          DraftScratchpad,
          "displayName" | "companionMode" | "companionPersonaId" | "agentBotId" | "allowedToolCategories"
        >
      >
    ) => {
      await db.draftScratchpads.update(id, data)
      const existing = scratchpads.find((scratchpad) => scratchpad.id === id)
      if (existing) {
        upsertDraftScratchpadInCache(workspaceId, { ...existing, ...data })
      }
    },
    [scratchpads, workspaceId]
  )

  const deleteScratchpad = useCallback(
    async (id: string) => {
      await db.draftScratchpads.delete(id)
      deleteDraftScratchpadFromCache(workspaceId, id)
      await purgeScopeDrafts(workspaceId, `stream:${id}`)
    },
    [workspaceId]
  )

  const getScratchpad = useCallback(
    (id: string): DraftScratchpad | undefined => {
      return scratchpads?.find((s) => s.id === id)
    },
    [scratchpads]
  )

  return {
    scratchpads,
    createScratchpad,
    updateScratchpad,
    deleteScratchpad,
    getScratchpad,
  }
}
