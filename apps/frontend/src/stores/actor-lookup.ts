import {
  getAvatarUrl,
  getBotAvatarUrl,
  getPersonaAvatarUrl,
  resolveActiveStatus,
  resolveNotificationPause,
  type ActiveNotificationPause,
  type ActiveStatus,
  type AuthorType,
  type Bot,
  type EmojiEntry,
  type Persona,
  type User,
} from "@threahq/types"
import * as emojiPicker from "@/lib/emoji-picker"
import * as perfCapture from "@/lib/perf/capture"

export type ActorStatus = ActiveStatus

interface ActorAvatarInfo {
  fallback: string
  slug?: string
  avatarUrl?: string
  status?: ActorStatus
  dnd?: ActiveNotificationPause
}

export interface ActorLookup {
  getActorName: (actorId: string | null, actorType: AuthorType | null) => string
  findActorName: (actorId: string | null, actorType: AuthorType | null) => string | null
  getActorInitials: (actorId: string | null, actorType: AuthorType | null) => string
  getActorAvatar: (actorId: string | null, actorType: AuthorType | null) => ActorAvatarInfo
  getUser: (userId: string) => User | undefined
  getPersona: (personaId: string) => Persona | undefined
  getBot: (botId: string) => Bot | undefined
}

export interface WorkspaceEmojiIndexes {
  workspaceId: string | null
  emojis: EmojiEntry[]
  emojiWeights: Record<string, number>
  toEmoji: (shortcode: string) => string | null
  getEmoji: (shortcode: string) => EmojiEntry | undefined
  toShortcode: (emoji: string) => string | null
  fromEmoticon: (emoticon: string) => string | null
}

export function actorTypeFromId(id: string): AuthorType {
  if (id.startsWith("persona_")) return "persona"
  if (id.startsWith("bot_")) return "bot"
  return "user"
}

let emojiIndexes = new WeakMap<EmojiEntry[], WorkspaceEmojiIndexes>()

const EMPTY_EMOJI_INDEXES: WorkspaceEmojiIndexes = {
  workspaceId: null,
  emojis: Object.freeze([]) as unknown as EmojiEntry[],
  emojiWeights: Object.freeze({}) as Record<string, number>,
  getEmoji: () => undefined,
  toEmoji: () => null,
  toShortcode: () => null,
  fromEmoticon: () => null,
}

interface ActorRow {
  id: string
}

interface ActorCopyRow extends ActorRow {
  name: string
  avatarEmoji: string | null
}

interface ActorLookupEntry {
  workspaceId: string
  personas: readonly ActorRow[]
  bots: readonly ActorRow[]
  actorCopies: readonly ActorCopyRow[]
  lookup: ActorLookup
}

let actorLookups = new WeakMap<readonly ActorRow[], WeakMap<(shortcode: string) => string | null, ActorLookupEntry>>()

export function getWorkspaceEmojiIndexes(
  workspaceId: string,
  emojis: EmojiEntry[],
  emojiWeights: Record<string, number>
): WorkspaceEmojiIndexes {
  const cached = emojiIndexes.get(emojis)
  if (cached && cached.workspaceId === workspaceId && cached.emojiWeights === emojiWeights) return cached
  if (emojis.length === 0 && Object.keys(emojiWeights).length === 0) return EMPTY_EMOJI_INDEXES

  const stopTimer = perfCapture.getPerfCapture().time("actors.lookupBuild")
  const shortcodeIndex = emojiPicker.buildShortcodeIndex(emojis)
  const reverseIndex = new Map<string, string>()
  const emoticonIndex = new Map<string, string>()
  for (const entry of emojis) {
    reverseIndex.set(entry.emoji, entry.shortcode)
    for (const emoticon of entry.emoticons ?? []) emoticonIndex.set(emoticon, entry.emoji)
  }
  stopTimer()

  const getEmoji = (shortcode: string): EmojiEntry | undefined =>
    shortcodeIndex.get(emojiPicker.stripShortcodeColons(shortcode))
  const indexes: WorkspaceEmojiIndexes = {
    workspaceId,
    emojis,
    emojiWeights,
    getEmoji,
    toEmoji: (shortcode: string) => getEmoji(shortcode)?.emoji ?? null,
    toShortcode: (emoji: string) => reverseIndex.get(emoji) ?? null,
    fromEmoticon: (emoticon: string) => emoticonIndex.get(emoticon) ?? null,
  }
  emojiIndexes.set(emojis, indexes)
  return indexes
}

export function getActorLookup(
  workspaceId: string,
  users: readonly ActorRow[],
  personas: readonly ActorRow[],
  bots: readonly ActorRow[],
  actorCopies: readonly ActorCopyRow[],
  toEmoji: (shortcode: string) => string | null
): ActorLookup {
  const byResolver = actorLookups.get(users)
  const cached = byResolver?.get(toEmoji)
  if (
    cached &&
    cached.workspaceId === workspaceId &&
    cached.personas === personas &&
    cached.bots === bots &&
    cached.actorCopies === actorCopies
  ) {
    return cached.lookup
  }

  const userMap = new Map(users.map((u) => [u.id, u as User]))
  const personaMap = new Map(personas.map((p) => [p.id, p as Persona]))
  const botMap = new Map(bots.map((b) => [b.id, b as Bot]))
  const copyMap = new Map(actorCopies.map((c) => [c.id, c]))

  const getUser = (userId: string): User | undefined => userMap.get(userId)
  const getPersona = (personaId: string): Persona | undefined => personaMap.get(personaId)
  const getBot = (botId: string): Bot | undefined => botMap.get(botId)

  const findActorName = (actorId: string | null, actorType: AuthorType | null): string | null => {
    if (!actorId) return null
    if (actorType === "system") return "Threa"
    if (actorType === "persona") return personaMap.get(actorId)?.name ?? copyMap.get(actorId)?.name ?? null
    if (actorType === "bot") return botMap.get(actorId)?.name ?? copyMap.get(actorId)?.name ?? null
    return userMap.get(actorId)?.name || null
  }

  const getActorName = (actorId: string | null, actorType: AuthorType | null): string => {
    const name = findActorName(actorId, actorType)
    if (name !== null) return name
    if (!actorId) return "Unknown"
    if (actorType === "persona") return "AI Companion"
    if (actorType === "bot") return "Bot"
    return actorId.substring(0, 8)
  }

  const getActorInitials = (actorId: string | null, actorType: AuthorType | null): string => {
    if (!actorId) return "?"
    if (actorType === "system") return "T"

    if (actorType === "persona") {
      const persona = personaMap.get(actorId) ?? copyMap.get(actorId)
      if (persona?.avatarEmoji) return toEmoji(persona.avatarEmoji) ?? persona.avatarEmoji
      return initialsFrom(persona?.name) ?? "AI"
    }

    if (actorType === "bot") {
      const bot = botMap.get(actorId) ?? copyMap.get(actorId)
      if (bot?.avatarEmoji) return toEmoji(bot.avatarEmoji) ?? bot.avatarEmoji
      return initialsFrom(bot?.name) ?? "B"
    }

    return initialsFrom(userMap.get(actorId)?.name) ?? actorId.substring(0, 2).toUpperCase()
  }

  const getActorAvatar = (actorId: string | null, actorType: AuthorType | null): ActorAvatarInfo => {
    const fallback = getActorInitials(actorId, actorType)

    if (actorType === "system") return { fallback }

    if (actorType === "persona" && actorId) {
      const persona = personaMap.get(actorId)
      const avatarUrl = getPersonaAvatarUrl(workspaceId, persona?.avatarUrl, 64)
      if (avatarUrl) return { fallback, slug: persona?.slug, avatarUrl }
      return { fallback, slug: persona?.slug }
    }

    if (actorType === "bot" && actorId) {
      const bot = getBot(actorId)
      const avatarUrl = getBotAvatarUrl(workspaceId, bot?.avatarUrl, 64)
      if (avatarUrl) return { fallback, avatarUrl }
      return { fallback }
    }

    if (actorId) {
      const workspaceUser = userMap.get(actorId)
      const status = resolveUserStatus(workspaceUser)
      const dnd = resolveUserDnd(workspaceUser)
      const avatarUrl = getAvatarUrl(workspaceId, workspaceUser?.avatarUrl, 64)
      const info: ActorAvatarInfo = { fallback }
      if (avatarUrl) info.avatarUrl = avatarUrl
      if (status) info.status = status
      if (dnd) info.dnd = dnd
      return info
    }

    return { fallback }
  }

  const lookup: ActorLookup = {
    getActorName,
    findActorName,
    getActorInitials,
    getActorAvatar,
    getUser,
    getPersona,
    getBot,
  }
  const resolvers = byResolver ?? new WeakMap<(shortcode: string) => string | null, ActorLookupEntry>()
  resolvers.set(toEmoji, { workspaceId, personas, bots, actorCopies, lookup })
  actorLookups.set(users, resolvers)
  return lookup
}

function resolveUserStatus(user: User | undefined): ActorStatus | undefined {
  if (!user) return undefined
  return (
    resolveActiveStatus({
      statusEmoji: user.statusEmoji ?? null,
      statusText: user.statusText ?? null,
      statusExpiresAt: user.statusExpiresAt ?? null,
    }) ?? undefined
  )
}

function resolveUserDnd(user: User | undefined): ActiveNotificationPause | null {
  if (!user) return null
  return resolveNotificationPause({
    statusEmoji: user.statusEmoji ?? null,
    statusText: user.statusText ?? null,
    statusExpiresAt: user.statusExpiresAt ?? null,
    statusPausesNotifications: user.statusPausesNotifications ?? false,
    notificationsPausedUntil: user.notificationsPausedUntil ?? null,
    notificationsPausedIndefinitely: user.notificationsPausedIndefinitely ?? false,
  })
}

function initialsFrom(name: string | null | undefined): string | undefined {
  if (!name) return undefined
  const words = name.split(" ")
  return words
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase()
}

export function resetActorLookups(): void {
  actorLookups = new WeakMap()
  emojiIndexes = new WeakMap()
}
