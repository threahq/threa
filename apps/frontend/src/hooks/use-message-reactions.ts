import { useCallback } from "react"
import { toast } from "sonner"
import { isPermanentApiError } from "@/api"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
import { applyReactionAnswer, type ReactionDelta } from "@/sync/stream-sync"
import { useWorkspaceUserId } from "./use-workspaces"
import { useWorkspaceEmoji } from "./use-workspace-emoji"
import { enqueueReaction, hasPendingReaction } from "@/sync/operation-queue"
import { useSyncEngine } from "@/sync/sync-engine"
import { db } from "@/db"
import { stripShortcodeColons } from "@/lib/emoji-picker"

export function reactionShortcodes(reactions: Record<string, string[]> | null | undefined): Set<string> {
  if (!reactions) return new Set()
  return new Set(Object.keys(reactions).map(stripShortcodeColons))
}

interface UseMessageReactionsResult {
  addReaction: (emoji: string) => Promise<void>
  removeReaction: (emoji: string) => Promise<void>
  toggleReaction: (
    shortcode: string,
    reactions: Record<string, string[]>,
    currentUserId: string | null
  ) => Promise<void>
  toggleReactionKey: (key: string, reactions: Record<string, string[]>, currentUserId: string | null) => Promise<void>
  toggleByEmoji: (emoji: string, reactions: Record<string, string[]>, currentUserId: string | null) => Promise<void>
}

export function useMessageReactions(workspaceId: string, messageId: string): UseMessageReactionsResult {
  const { toEmoji, toShortcode, getEmoji } = useWorkspaceEmoji(workspaceId)
  const syncEngine = useSyncEngine()
  const userId = useWorkspaceUserId(workspaceId)

  const queueReaction = useCallback(
    async (change: ReactionDelta, emoji: string, key: string, keyIsStored: boolean) => {
      const row =
        (await db.events
          .where("[workspaceId+payload.messageId]")
          .equals([workspaceId, messageId])
          .filter((event) => event.eventType === "message_created")
          .first()) ?? (await db.conversationMessages.get([workspaceId, messageId]))
      const local = keyIsStored && row && userId ? { streamId: row.streamId, userId } : null
      await enqueueReaction(workspaceId, change, { messageId, emoji, key, ...local })
      syncEngine.kickOperationQueue()
    },
    [workspaceId, messageId, userId, syncEngine]
  )

  const sendReaction = useCallback(
    async (change: ReactionDelta, emoji: string): Promise<boolean> => {
      const shortcode = toShortcode(emoji)
      const key = shortcode ? `:${shortcode}:` : emoji
      if (!(await hasPendingReaction(workspaceId, messageId, key))) {
        let answer: ReactionAnswer | null = null
        try {
          answer =
            change === "added"
              ? await messagesApi.addReaction(workspaceId, messageId, emoji)
              : await messagesApi.removeReaction(workspaceId, messageId, emoji)
        } catch (err) {
          if (isPermanentApiError(err)) {
            toast.error(change === "added" ? "Couldn't add that reaction." : "Couldn't remove that reaction.")
            return false
          }
        }
        if (answer) {
          await applyReactionAnswer(workspaceId, answer, change)
          return true
        }
      }
      await queueReaction(change, emoji, key, change === "removed" || shortcode !== null)
      return true
    },
    [workspaceId, messageId, queueReaction, toShortcode]
  )

  const addReaction = useCallback(
    async (emoji: string) => {
      if (!(await sendReaction("added", emoji))) return

      const shortcode = toShortcode(emoji)
      if (shortcode) {
        db.workspaceMetadata.get(workspaceId).then((meta) => {
          if (!meta) return
          return db.workspaceMetadata.update(workspaceId, {
            emojiWeights: { ...meta.emojiWeights, [shortcode]: (meta.emojiWeights[shortcode] ?? 0) + 1 },
          })
        })
      }
    },
    [workspaceId, sendReaction, toShortcode]
  )

  const removeReaction = useCallback(
    async (emoji: string) => {
      await sendReaction("removed", emoji)
    },
    [sendReaction]
  )

  const ownReactionKey = useCallback(
    (shortcode: string, reactions: Record<string, string[]>, userId: string): string | null => {
      const name = stripShortcodeColons(shortcode)
      const entry = getEmoji(name)
      const names = entry ? [entry.shortcode, ...entry.aliases] : [name]
      const keys = names.flatMap((n) => [`:${n}:`, n])
      return keys.find((key) => reactions[key]?.includes(userId)) ?? null
    },
    [getEmoji]
  )

  const toggleReaction = useCallback(
    async (shortcode: string, reactions: Record<string, string[]>, currentUserId: string | null) => {
      if (!currentUserId) return
      const storedKey = ownReactionKey(shortcode, reactions, currentUserId)
      if (storedKey) {
        await removeReaction(storedKey)
        return
      }
      const emoji = toEmoji(shortcode)
      if (!emoji) toast.error("Could not resolve emoji")
      else await addReaction(emoji)
    },
    [ownReactionKey, toEmoji, addReaction, removeReaction]
  )

  const toggleReactionKey = useCallback(
    async (key: string, reactions: Record<string, string[]>, currentUserId: string | null) => {
      if (!currentUserId) return
      if (reactions[key]?.includes(currentUserId)) {
        await removeReaction(key)
        return
      }
      const emoji = toEmoji(stripShortcodeColons(key))
      if (!emoji) toast.error("Could not resolve emoji")
      else await addReaction(emoji)
    },
    [toEmoji, addReaction, removeReaction]
  )

  const toggleByEmoji = useCallback(
    async (emoji: string, reactions: Record<string, string[]>, currentUserId: string | null) => {
      if (!currentUserId) return
      const storedKey = ownReactionKey(toShortcode(emoji) ?? emoji, reactions, currentUserId)
      if (storedKey) await removeReaction(storedKey)
      else await addReaction(emoji)
    },
    [ownReactionKey, toShortcode, addReaction, removeReaction]
  )

  return { addReaction, removeReaction, toggleReaction, toggleReactionKey, toggleByEmoji }
}
