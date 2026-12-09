import type { RenderableMessage } from "@/components/message/message-item"

export const AUTHOR_RUN_WINDOW_MS = 5 * 60_000

export interface AuthorRunRow {
  authorId: string | null
  authorType: string | null
  createdAtMs: number
  breaksRun?: boolean
}

export interface AuthorRunOptions {
  boundary?: "inclusive" | "exclusive"
}

export function isSameAuthorRun(prev: AuthorRunRow, next: AuthorRunRow, options: AuthorRunOptions = {}): boolean {
  if (prev.breaksRun || next.breaksRun) return false
  if (prev.authorId !== next.authorId || prev.authorType !== next.authorType) return false
  const elapsed = next.createdAtMs - prev.createdAtMs
  return options.boundary === "exclusive" ? elapsed < AUTHOR_RUN_WINDOW_MS : elapsed <= AUTHOR_RUN_WINDOW_MS
}

export function isContinuation(prev: RenderableMessage, cur: RenderableMessage): boolean {
  const a = toRunRow(prev)
  const b = toRunRow(cur)
  const [earlier, later] = a.createdAtMs <= b.createdAtMs ? [a, b] : [b, a]
  return isSameAuthorRun(earlier, later, { boundary: "exclusive" })
}

function toRunRow(message: RenderableMessage): AuthorRunRow {
  return {
    authorId: message.authorId,
    authorType: message.authorType,
    createdAtMs: new Date(message.createdAt).getTime(),
    breaksRun: Boolean(message.deletedAt),
  }
}
