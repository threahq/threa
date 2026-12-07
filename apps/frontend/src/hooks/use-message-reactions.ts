import { useCallback } from "react"
import { toast } from "sonner"
import { isPermanentApiError } from "@/api"
import { messagesApi, type ReactionAnswer } from "@/api/messages"
import { applyReactionAnswer } from "@/sync/stream-sync"
import { useWorkspaceEmoji } from "./use-workspace-emoji"
import { enqueueOperation } from "@/sync/operation-queue"
import { useSyncEngine } from "@/sync/sync-engine"
import { db } from "@/db"
import { stripShortcodeColons } from "@/lib/emoji-picker"

/** Derive the set of all reacted shortcodes (stripped) from a reactions dict. */
export function reactionShortcodes(reactions: Record<string, string[]> | null | undefined): Set<string> {
  if (!reactions) return new Set()
  return new Set(Object.keys(reactions).map(stripShortcodeColons))
}

interface UseMessageReactionsResult {
  /** Add a reaction (emoji character, e.g. "👍") */
  addReaction: (emoji: string) => Promise<void>
  /** Remove a reaction (emoji character) */
  removeReaction: (emoji: string) => Promise<void>
  /** Toggle by shortcode: remove if user already reacted, add otherwise */
  toggleReaction: (
    shortcode: string,
    reactions: Record<string, string[]>,
    currentUserId: string | null
  ) => Promise<void>
  /** Toggle by emoji character: looks up the shortcode in the reactions dict,
   *  removes if user already reacted, adds otherwise */
  toggleByEmoji: (emoji: string, reactions: Record<string, string[]>, currentUserId: string | null) => Promise<void>
}

async function applyAnswer(workspaceId: string, answer: ReactionAnswer, change: "added" | "removed") {
  try {
    await applyReactionAnswer(workspaceId, answer, change)
  } catch (error) {
    console.error("[useMessageReactions] Applying the reaction answer failed", error)
  }
}

export function useMessageReactions(workspaceId: string, messageId: string): UseMessageReactionsResult {
  const { toEmoji, toShortcode } = useWorkspaceEmoji(workspaceId)
  const syncEngine = useSyncEngine()

  const addReaction = useCallback(
    async (emoji: string) => {
      let answer: ReactionAnswer | null = null
      try {
        answer = await messagesApi.addReaction(workspaceId, messageId, emoji)
      } catch (err) {
        if (isPermanentApiError(err)) {
          toast.error("Couldn't add that reaction.")
          return
        }
        // Enqueue for retry when back online
        await enqueueOperation(workspaceId, "add_reaction", { messageId, emoji })
        syncEngine.kickOperationQueue()
      }
      if (answer) await applyAnswer(workspaceId, answer, "added")

      // Bump the local emoji weight once the reaction is made or queued, so the
      // quick-bar re-ranks without needing a page reload. Fire-and-forget — non-critical.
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
    [workspaceId, messageId, syncEngine, toShortcode]
  )

  const removeReaction = useCallback(
    async (emoji: string) => {
      let answer: ReactionAnswer
      try {
        answer = await messagesApi.removeReaction(workspaceId, messageId, emoji)
      } catch (err) {
        if (isPermanentApiError(err)) {
          toast.error("Couldn't remove that reaction.")
          return
        }
        await enqueueOperation(workspaceId, "remove_reaction", { messageId, emoji })
        syncEngine.kickOperationQueue()
        return
      }
      await applyAnswer(workspaceId, answer, "removed")
    },
    [workspaceId, messageId, syncEngine]
  )

  const toggleReaction = useCallback(
    async (shortcode: string, reactions: Record<string, string[]>, currentUserId: string | null) => {
      if (!currentUserId) return
      const emoji = toEmoji(shortcode)
      // Reactions dict keys are colon-wrapped (":laughing:"), check both formats
      const colonWrapped = `:${stripShortcodeColons(shortcode)}:`
      const userIds = reactions[colonWrapped] ?? reactions[shortcode] ?? []
      const hasReacted = userIds.includes(currentUserId)
      if (hasReacted) {
        await removeReaction(emoji ?? colonWrapped)
      } else if (!emoji) {
        toast.error("Could not resolve emoji")
      } else {
        await addReaction(emoji)
      }
    },
    [toEmoji, addReaction, removeReaction]
  )

  const toggleByEmoji = useCallback(
    async (emoji: string, reactions: Record<string, string[]>, currentUserId: string | null) => {
      if (!currentUserId) return
      // A deleted custom emoji resolves to no shortcode; its `:name:` still keys the reaction to remove.
      const shortcode = toShortcode(emoji) ?? stripShortcodeColons(emoji)
      if (shortcode) {
        // Reactions dict keys are colon-wrapped (":laughing:"), check both formats
        const colonWrapped = `:${shortcode}:`
        const userIds = reactions[colonWrapped] ?? reactions[shortcode] ?? []
        if (userIds.includes(currentUserId)) {
          await removeReaction(emoji)
          return
        }
      }
      await addReaction(emoji)
    },
    [toShortcode, addReaction, removeReaction]
  )

  return { addReaction, removeReaction, toggleReaction, toggleByEmoji }
}
