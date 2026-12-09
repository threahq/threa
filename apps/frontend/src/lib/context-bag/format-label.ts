export interface ContextRefLabelInput {
  kind?: string | null
  displayName?: string | null
  slug?: string | null
  streamType?: string | null
  itemCount?: number | null
  fromMessageId?: string | null
  toMessageId?: string | null
}

const ANONYMOUS_FALLBACK = "this thread"

function streamHandle(input: ContextRefLabelInput): string {
  if (input.slug) return `#${input.slug}`
  if (input.displayName) return input.displayName
  return ANONYMOUS_FALLBACK
}

export function formatContextRefLabel(input: ContextRefLabelInput): string {
  if (input.kind === "conversation") {
    if (typeof input.itemCount === "number" && input.itemCount > 0) {
      const noun = input.itemCount === 1 ? "message" : "messages"
      return `${input.itemCount} ${noun} in this conversation`
    }
    return "This conversation"
  }

  const handle = streamHandle(input)
  if (input.kind === "viewport") return `What you saw in ${handle}`

  const isAnchored = Boolean(input.fromMessageId || input.toMessageId)

  if (isAnchored) {
    return `Slice of ${handle}`
  }

  if (typeof input.itemCount === "number" && input.itemCount > 0) {
    const noun = input.itemCount === 1 ? "message" : "messages"
    return `${input.itemCount} ${noun} in ${handle}`
  }

  return `Thread in ${handle}`
}
