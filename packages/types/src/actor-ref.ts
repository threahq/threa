export const MENTION_ACTOR_TYPES = ["user", "persona", "bot"] as const
export type MentionActorType = (typeof MENTION_ACTOR_TYPES)[number]

export interface MentionActorRef {
  actorType: MentionActorType
  actorId: string
}

export const MENTION_BROADCAST_HERE = "broadcast:here"
export const MENTION_BROADCAST_CHANNEL = "broadcast:channel"

const USER_ID_PREFIX = "usr_"
const PERSONA_ID_PREFIX = "persona_"
const BOT_ID_PREFIX = "bot_"
const STREAM_ID_PREFIX = "stream_"
const BROADCAST_ID_PREFIX = "broadcast:"

export function isResolvedMentionId(id: string): boolean {
  return (
    id.startsWith(USER_ID_PREFIX) ||
    id.startsWith(PERSONA_ID_PREFIX) ||
    id.startsWith(BOT_ID_PREFIX) ||
    id.startsWith(BROADCAST_ID_PREFIX)
  )
}

export function isResolvedChannelLinkId(id: string): boolean {
  return id.startsWith(STREAM_ID_PREFIX)
}

export function actorTypeFromMentionId(id: string): MentionActorType | "broadcast" | null {
  if (id.startsWith(USER_ID_PREFIX)) return "user"
  if (id.startsWith(PERSONA_ID_PREFIX)) return "persona"
  if (id.startsWith(BOT_ID_PREFIX)) return "bot"
  if (id.startsWith(BROADCAST_ID_PREFIX)) return "broadcast"
  return null
}
