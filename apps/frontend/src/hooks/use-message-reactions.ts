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
  /** Toggle the reaction stored under `key`, as a pill shows it: remove it if the user is in it, add its emoji otherwise */
  toggleReactionKey: (key: string, reactions: Record<string, string[]>, currentUserId: string | null) => Promise<void>
  /** Toggle by emoji character: looks up the shortcode in the reactions dict,
   *  removes if user already reacted, adds otherwise */
  toggleByEmoji: (emoji: string, reactions: Record<string, string[]>, currentUserId: string | null) => Promise<void>
}

export function useMessageReactions(workspaceId: string, messageId: string): UseMessageReactionsResult {
  const { toEmoji, toShortcode, getEmoji } = useWorkspaceEmoji(workspaceId)
  const syncEngine = useSyncEngine()
  const userId = useWorkspaceUserId(workspaceId)

  /**
   * Queues a reaction, shown at once when `key` is the key the server stores it
   * under; the queue replays it after any earlier change to the same reaction.
   */
  const queueReaction = useCallback(
    async (change: ReactionDelta, emoji: string, key: string, keyIsStored: boolean) => {
      // Older leads on a board card exist only in the conversation's copy.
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

  /**
   * Sends a reaction change, or queues it when the request fails without a
   * verdict or an earlier change to the same reaction is still queued, which a
   * direct request would overtake. Resolves false when the server refused it.
   */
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
      // A removal names the key as stored; an add without a shortcode is stored under one only the server knows.
      await queueReaction(change, emoji, key, change === "removed" || shortcode !== null)
      return true
    },
    [workspaceId, messageId, queueReaction, toShortcode]
  )

  const addReaction = useCallback(
    async (emoji: string) => {
      if (!(await sendReaction("added", emoji))) return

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
    [workspaceId, sendReaction, toShortcode]
  )

  const removeReaction = useCallback(
    async (emoji: string) => {
      await sendReaction("removed", emoji)
    },
    [sendReaction]
  )

  /**
   * The reactions key the user's reaction to `shortcode` is stored under. API
   * and bridge callers can store an alias (`:thumbsup:` for `+1`), and removal
   * must name the key as stored. Keys may carry colons or not.
   */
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
      // A deleted custom emoji resolves to no shortcode; its `:name:` still keys the reaction to remove.
      const storedKey = ownReactionKey(toShortcode(emoji) ?? emoji, reactions, currentUserId)
      if (storedKey) await removeReaction(storedKey)
      else await addReaction(emoji)
    },
    [ownReactionKey, toShortcode, addReaction, removeReaction]
  )

  return { addReaction, removeReaction, toggleReaction, toggleReactionKey, toggleByEmoji }
}
