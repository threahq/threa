import { PANEL_PARAM, parsePanelLayout, primaryPanelOf } from "./panel-tabs"

const STREAM_PATH = /^\/w\/[^/]+\/s\/([^/]+)$/
const MEMO_PATH = /^\/w\/[^/]+\/memos\/([^/]+)$/
const DELEGATION_PATH = /^\/w\/[^/]+\/delegations\/([^/]+)$/
const BOARD_PATH = /^\/w\/[^/]+\/board$/
const WORKSPACE_PATH = /^\/w\/([^/]+)\//

const CONVERSATION_PANEL_PREFIX = "conv:"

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
