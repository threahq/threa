import { PANEL_PARAM, parsePanelLayout, primaryPanelOf } from "./panel-tabs"

/** Mirrors the backend `parseInAppLink` path shapes (`url-utils.ts`). */
const STREAM_PATH = /^\/w\/[^/]+\/s\/([^/]+)$/
const MEMO_PATH = /^\/w\/[^/]+\/memos\/([^/]+)$/
const DELEGATION_PATH = /^\/w\/[^/]+\/delegations\/([^/]+)$/
const BOARD_PATH = /^\/w\/[^/]+\/board$/
const WORKSPACE_PATH = /^\/w\/([^/]+)\//

/** Panel-id prefix a conversation deep-link carries in `?panel=` (mirrors `CONVERSATION_PANEL_PREFIX`). */
const CONVERSATION_PANEL_PREFIX = "conv:"

/** A draft link classified as an in-app target, carrying its parsed ids, or a plain web link. */
export type DraftLinkRef =
  | { kind: "web"; url: string; host: string }
  | { kind: "stream"; url: string; workspaceId: string; streamId: string }
  | { kind: "message"; url: string; workspaceId: string; streamId: string; messageId: string }
  | { kind: "memo"; url: string; workspaceId: string; memoId: string }
  | { kind: "conversation"; url: string; workspaceId: string; conversationId: string }
  | { kind: "delegation"; url: string; workspaceId: string; delegationId: string }

function currentOrigin(): string | null {
  return typeof window === "undefined" ? null : window.location.origin
}

/**
 * Classify a draft URL into an in-app target (stream / message / memo /
 * conversation / delegation at this app's origin) or a plain web link. In-app path shapes mirror the backend
 * `parseInAppLink`; a same-origin URL that isn't a recognized resource (e.g.
 * `/settings`) falls through to a web link. Returns null for non-http(s) URLs.
 */
export function classifyDraftLink(url: string, origin: string | null = currentOrigin()): DraftLinkRef | null {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null

  if (origin && parsed.origin === origin) {
    const workspaceId = parsed.pathname.match(WORKSPACE_PATH)?.[1]
    if (workspaceId) {
      const streamId = parsed.pathname.match(STREAM_PATH)?.[1]
      if (streamId) {
        const messageId = parsed.searchParams.get("m")
        return messageId
          ? { kind: "message", url, workspaceId, streamId, messageId }
          : { kind: "stream", url, workspaceId, streamId }
      }
      const memoId = parsed.pathname.match(MEMO_PATH)?.[1]
      if (memoId) return { kind: "memo", url, workspaceId, memoId }
      const delegationId = parsed.pathname.match(DELEGATION_PATH)?.[1]
      if (delegationId) return { kind: "delegation", url, workspaceId, delegationId }
      if (BOARD_PATH.test(parsed.pathname)) {
        const panel = primaryPanelOf(parsePanelLayout(parsed.searchParams.get(PANEL_PARAM)))
        if (panel?.startsWith(CONVERSATION_PANEL_PREFIX)) {
          const conversationId = panel.slice(CONVERSATION_PANEL_PREFIX.length)
          if (conversationId) return { kind: "conversation", url, workspaceId, conversationId }
        }
      }
    }
  }

  return { kind: "web", url, host: parsed.hostname.replace(/^www\./, "") }
}
