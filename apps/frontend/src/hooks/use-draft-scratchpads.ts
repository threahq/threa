import { useCallback } from "react"
import { db, getActiveDb, type DraftScratchpad, type PendingStreamCreation, type ThreaDatabase } from "@/db"
import { getAccountGeneration } from "@/db/event-writes"
import {
  deleteDraftScratchpadFromCache,
  upsertDraftScratchpadInCache,
  useDraftScratchpadsFromStore,
} from "@/stores/draft-store"
import { purgeScopeDrafts } from "./use-draft-message"
import { CompanionModes, type CompanionMode, type UserPreferences } from "@threahq/types"
import { resolveNewScratchpadBot } from "./use-active-bot-presence"

export function generateDraftId(): string {
  const timestamp = Date.now().toString(36)
  const random = Math.random().toString(36).substring(2, 10)
  return `draft_${timestamp}${random}`
}

type DraftAgent = "companionMode" | "companionPersonaId" | "agentBotId" | "agentModel"

export function draftAgentCreation(draft: Pick<DraftScratchpad, DraftAgent>): Pick<PendingStreamCreation, DraftAgent> {
  return {
    companionMode: draft.agentBotId ? CompanionModes.OFF : draft.companionMode,
    companionPersonaId: draft.companionPersonaId,
    agentBotId: draft.agentBotId,
    agentModel: draft.agentBotId ? draft.agentModel : undefined,
  }
}

type NewScratchpadBot = Required<Pick<DraftScratchpad, "agentBotId">> & Pick<DraftScratchpad, "agentModel">

async function newScratchpadBot(database: ThreaDatabase, workspaceId: string): Promise<NewScratchpadBot | null> {
  const preferences = (await database.userPreferences.get(workspaceId)) as UserPreferences | undefined
  if (!preferences) return null
  const botIds = [preferences.defaultAgentBotId, preferences.lastAgentBotId].filter((id): id is string => !!id)
  const resolved = resolveNewScratchpadBot(preferences, await database.bots.bulkGet(botIds))
  if (!resolved) return null
  const { bot, agentModel } = resolved
  return { agentBotId: bot.id, ...(agentModel !== undefined && { agentModel }) }
}

export async function newScratchpadAgent(
  database: ThreaDatabase,
  workspaceId: string,
  companionMode: CompanionMode
): Promise<Pick<DraftScratchpad, "companionMode" | "agentBotId" | "agentModel">> {
  if (companionMode !== CompanionModes.ON) return { companionMode }
  const bot = await newScratchpadBot(database, workspaceId).catch((error: unknown) => {
    console.error("Failed to read the default agent for a new scratchpad", error)
    return null
  })
  return bot ? { companionMode: CompanionModes.OFF, ...bot } : { companionMode }
}

export async function deleteDraftScratchpad(workspaceId: string, id: string): Promise<void> {
  await db.draftScratchpads.delete(id)
  deleteDraftScratchpadFromCache(workspaceId, id)
  await purgeScopeDrafts(workspaceId, `stream:${id}`)
}

export function useDraftScratchpads(workspaceId: string) {
  const scratchpads = useDraftScratchpadsFromStore(workspaceId)

  const createScratchpad = useCallback(
    async (companionMode: CompanionMode = "on"): Promise<string> => {
      const id = generateDraftId()
      const account = { generation: getAccountGeneration(), database: getActiveDb() }
      const scratchpad: DraftScratchpad = {
        id,
        workspaceId,
        displayName: null,
        ...(await newScratchpadAgent(account.database, workspaceId, companionMode)),
        createdAt: Date.now(),
      }
      await account.database.draftScratchpads.add(scratchpad)
      if (getAccountGeneration() === account.generation) upsertDraftScratchpadInCache(workspaceId, scratchpad)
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
          "displayName" | "companionMode" | "companionPersonaId" | "agentBotId" | "agentModel" | "allowedToolCategories"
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

  const deleteScratchpad = useCallback((id: string) => deleteDraftScratchpad(workspaceId, id), [workspaceId])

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
