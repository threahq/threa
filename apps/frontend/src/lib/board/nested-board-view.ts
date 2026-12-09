import type { CachedBoardPost } from "@/db"

export function projectNestedBoardView(
  posts: CachedBoardPost[],
  parentIdOf: (conversationId: string) => string | null
): CachedBoardPost[] {
  if (posts.length === 0) return posts
  const present = new Set(posts.map((post) => post.conversation.id))

  const nearestPresentAncestor = (id: string): string | null => {
    const seen = new Set<string>([id])
    let current = parentIdOf(id)
    while (current && !seen.has(current)) {
      if (present.has(current)) return current
      seen.add(current)
      current = parentIdOf(current)
    }
    return null
  }

  const suppressed = new Set<string>()
  for (const post of posts) {
    if (nearestPresentAncestor(post.conversation.id)) suppressed.add(post.conversation.id)
  }

  const nearestSurvivingAncestor = (id: string): string | null => {
    const seen = new Set<string>([id])
    let current = parentIdOf(id)
    while (current && !seen.has(current)) {
      if (present.has(current) && !suppressed.has(current)) return current
      seen.add(current)
      current = parentIdOf(current)
    }
    return null
  }

  const effectiveMs = new Map<string, number>()
  const foldedStreams = new Map<string, Set<string>>()
  for (const post of posts) {
    const id = post.conversation.id
    if (!suppressed.has(id)) continue
    const ancestor = nearestSurvivingAncestor(id)
    if (!ancestor) continue
    effectiveMs.set(ancestor, Math.max(effectiveMs.get(ancestor) ?? Number.NEGATIVE_INFINITY, post._lastActivityMs))
    let streams = foldedStreams.get(ancestor)
    if (!streams) {
      streams = new Set<string>()
      foldedStreams.set(ancestor, streams)
    }
    streams.add(post.conversation.streamId)
    for (const streamId of post.streamIds ?? []) streams.add(streamId)
  }

  const survivors: CachedBoardPost[] = []
  for (const post of posts) {
    const id = post.conversation.id
    if (suppressed.has(id)) continue
    const bumpedMs = effectiveMs.get(id)
    const folded = foldedStreams.get(id)
    if (bumpedMs === undefined && !folded) {
      survivors.push(post)
      continue
    }
    const streamIds = folded ? [...new Set([...(post.streamIds ?? []), ...folded])] : post.streamIds
    const eff = bumpedMs !== undefined && bumpedMs > post._lastActivityMs ? bumpedMs : post._lastActivityMs
    survivors.push(
      eff > post._lastActivityMs
        ? {
            ...post,
            _lastActivityMs: eff,
            streamIds,
            conversation: { ...post.conversation, lastActivityAt: new Date(eff).toISOString() },
          }
        : { ...post, streamIds }
    )
  }

  survivors.sort((a, b) => b._lastActivityMs - a._lastActivityMs)
  return survivors
}
