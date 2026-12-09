export const SLUG_MAX_LENGTH = 50

export const SLUG_PATTERN = /^[a-z](?:[a-z0-9_-]*[a-z0-9])?$/

const SLUG_TOKEN = "[a-z](?:[a-z0-9_-]*[a-z0-9])?"

export const TRIGGER_TOKEN_START = "(?<=^|[\\s(])"
export const TRIGGER_TOKEN_END = "(?=$|[\\s)]|[.,!?;:]+(?:$|[\\s)]))"

export const MENTION_PATTERN = new RegExp(`${TRIGGER_TOKEN_START}@(${SLUG_TOKEN})${TRIGGER_TOKEN_END}`, "g")

export const CHANNEL_PATTERN = new RegExp(`${TRIGGER_TOKEN_START}#(${SLUG_TOKEN})${TRIGGER_TOKEN_END}`, "g")

export function isValidSlug(slug: string): boolean {
  if (!slug || slug.length > SLUG_MAX_LENGTH) {
    return false
  }

  return SLUG_PATTERN.test(slug)
}

export const INVALID_SLUG_CHARS = /[^a-z0-9_-]/g

export const BROADCAST_SLUGS = ["channel", "here"] as const
export type BroadcastSlug = (typeof BROADCAST_SLUGS)[number]

export function isBroadcastSlug(slug: string): slug is BroadcastSlug {
  return BROADCAST_SLUGS.includes(slug as BroadcastSlug)
}
