import type { Querier } from "../../db"
import type { JSONContent } from "@threahq/types"
import { collectQuoteReplyMessageIds } from "@threahq/prosemirror"
import {
  MessageRepository,
  MessageVersionRepository,
  messageVersionKey,
  type Message,
  type MessageVersion,
  type MessageVersionKey,
} from "../messaging"
import { UserRepository } from "../workspaces"
import { PersonaRepository } from "./persona-repository"
import { logger } from "../../lib/logger"
import { escapeXmlAttr } from "@threahq/backend-common"

export const DEFAULT_MAX_QUOTE_DEPTH = 5

export const DEFAULT_MAX_TOTAL_RESOLVED = 100

export interface ResolveQuoteRepliesInput {
  seedMessages: Message[]
  accessibleStreamIds: Set<string>
  maxDepth?: number
  maxTotalResolved?: number
}

interface QuoteRef {
  messageId: string
  version: number | null
}

function collectQuoteReplyRefs(content: JSONContent | undefined): QuoteRef[] {
  const refs: QuoteRef[] = []
  const walk = (node: JSONContent | undefined): void => {
    if (!node) return
    if (node.type === "quoteReply") {
      const attrs = node.attrs as { messageId?: string; version?: number | null; private?: boolean } | undefined
      if (attrs?.messageId && attrs.private !== true)
        refs.push({ messageId: attrs.messageId, version: attrs.version ?? null })
    }
    for (const child of node.content ?? []) walk(child)
  }
  walk(content)
  return refs
}

export type PinnedQuoteVersions = Map<string, MessageVersion>

export interface ResolveQuoteRepliesResult {
  resolved: Map<string, Message>
  authorNames: Map<string, string>
  pinnedVersions: PinnedQuoteVersions
}

export async function resolveQuoteReplies(
  db: Querier,
  workspaceId: string,
  input: ResolveQuoteRepliesInput
): Promise<ResolveQuoteRepliesResult> {
  const maxDepth = input.maxDepth ?? DEFAULT_MAX_QUOTE_DEPTH
  const maxTotalResolved = input.maxTotalResolved ?? DEFAULT_MAX_TOTAL_RESOLVED
  const streamIdsArray = [...input.accessibleStreamIds]

  const resolved = new Map<string, Message>()
  const visited = new Set<string>(input.seedMessages.map((m) => m.id))

  let frontier: string[] = []
  for (const seed of input.seedMessages) {
    const quotedIds = collectQuoteReplyMessageIds(seed.contentJson)
    for (const quotedId of quotedIds) {
      if (visited.has(quotedId)) {
        logger.debug({ messageId: seed.id, quotedId, reason: "cycle" }, "Quote resolution skipped reference")
        continue
      }
      visited.add(quotedId)
      frontier.push(quotedId)
    }
  }

  let depth = 0
  while (frontier.length > 0 && depth < maxDepth && resolved.size < maxTotalResolved) {
    const remaining = maxTotalResolved - resolved.size
    const toFetch = frontier.length > remaining ? frontier.slice(0, remaining) : frontier
    if (toFetch.length < frontier.length) {
      for (const skipped of frontier.slice(toFetch.length)) {
        logger.debug({ quotedId: skipped, reason: "total_cap", maxTotalResolved }, "Quote resolution skipped reference")
      }
    }

    const fetched = await MessageRepository.findByIdsInStreams(db, workspaceId, toFetch, streamIdsArray)

    for (const requestedId of toFetch) {
      if (!fetched.has(requestedId)) {
        logger.debug(
          { quotedId: requestedId, reason: "not_accessible_or_not_found" },
          "Quote resolution skipped reference"
        )
      }
    }

    const nextFrontier: string[] = []
    for (const [id, message] of fetched) {
      resolved.set(id, message)
      const quotedIds = collectQuoteReplyMessageIds(message.contentJson)
      for (const quotedId of quotedIds) {
        if (visited.has(quotedId)) {
          logger.debug({ messageId: id, quotedId, reason: "cycle" }, "Quote resolution skipped reference")
          continue
        }
        visited.add(quotedId)
        nextFrontier.push(quotedId)
      }
    }

    frontier = nextFrontier
    depth++
  }

  if (frontier.length > 0) {
    const reason = depth >= maxDepth ? "depth_cap" : "total_cap"
    for (const skipped of frontier) {
      logger.debug({ quotedId: skipped, reason, maxDepth, maxTotalResolved }, "Quote resolution skipped reference")
    }
  }

  const authorNames = await resolveAuthorNamesForMessages(db, workspaceId, [...resolved.values()])

  const versionKeys: MessageVersionKey[] = []
  const seenKeys = new Set<string>()
  for (const message of [...input.seedMessages, ...resolved.values()]) {
    for (const quote of collectQuoteReplyRefs(message.contentJson)) {
      const target = resolved.get(quote.messageId)
      if (!target || quote.version === null || quote.version >= target.revision) continue
      const cacheKey = messageVersionKey(quote.messageId, quote.version)
      if (seenKeys.has(cacheKey)) continue
      seenKeys.add(cacheKey)
      versionKeys.push({ messageId: quote.messageId, versionNumber: quote.version })
    }
  }
  const pinnedVersions = await MessageVersionRepository.findByMessageVersions(db, workspaceId, versionKeys)

  return { resolved, authorNames, pinnedVersions }
}

export function renderMessageWithQuoteContext(
  message: Message,
  resolved: Map<string, Message>,
  authorNames: Map<string, string>,
  depth: number = 0,
  maxDepth: number = DEFAULT_MAX_QUOTE_DEPTH,
  pinnedVersions: PinnedQuoteVersions = new Map(),
  renderedStreamIds?: Set<string>
): string {
  const base = message.contentMarkdown
  if (depth >= maxDepth) return base

  const quotes = collectQuoteReplyRefs(message.contentJson)
  if (quotes.length === 0) return base

  const blocks: string[] = [base]
  const seenAtThisLevel = new Set<string>()
  for (const quote of quotes) {
    const pinKey = messageVersionKey(quote.messageId, quote.version ?? 0)
    if (seenAtThisLevel.has(pinKey)) continue
    seenAtThisLevel.add(pinKey)

    const quotedMessage = resolved.get(quote.messageId)
    if (!quotedMessage) continue

    const pinned =
      quote.version === null ? undefined : pinnedVersions.get(messageVersionKey(quote.messageId, quote.version))
    const body = pinned
      ? { ...quotedMessage, contentJson: pinned.contentJson, contentMarkdown: pinned.contentMarkdown }
      : quotedMessage

    const authorName = authorNames.get(quotedMessage.authorId) ?? "Unknown"
    const nestedContent = renderMessageWithQuoteContext(
      body,
      resolved,
      authorNames,
      depth + 1,
      maxDepth,
      pinnedVersions,
      renderedStreamIds
    )
    renderedStreamIds?.add(quotedMessage.streamId)
    const version = quote.version === null ? "" : ` version="${quote.version}"`

    blocks.push(
      `<quoted-source id="${escapeXmlAttr(quotedMessage.id)}" author="${escapeXmlAttr(authorName)}" streamId="${escapeXmlAttr(quotedMessage.streamId)}" createdAt="${quotedMessage.createdAt.toISOString()}"${version}>\n${nestedContent}\n</quoted-source>`
    )
  }

  return blocks.join("\n\n")
}

export function extractAppendedQuoteContext(rendered: string, base: string): string {
  if (rendered === base) return ""
  if (!rendered.startsWith(base)) {
    return rendered
  }
  const tail = rendered.slice(base.length)
  return tail.startsWith("\n\n") ? tail.slice(2) : tail
}

async function resolveAuthorNamesForMessages(
  db: Querier,
  workspaceId: string,
  messages: Message[]
): Promise<Map<string, string>> {
  if (messages.length === 0) return new Map()

  const userIds = new Set<string>()
  const personaIds = new Set<string>()
  for (const m of messages) {
    if (m.authorType === "user") userIds.add(m.authorId)
    else if (m.authorType === "persona") personaIds.add(m.authorId)
  }

  const [users, personas] = await Promise.all([
    userIds.size > 0 ? UserRepository.findByIds(db, workspaceId, [...userIds]) : Promise.resolve([]),
    personaIds.size > 0 ? PersonaRepository.findByIds(db, workspaceId, [...personaIds]) : Promise.resolve([]),
  ])

  const names = new Map<string, string>()
  for (const u of users) names.set(u.id, u.name)
  for (const p of personas) names.set(p.id, p.name)
  return names
}
