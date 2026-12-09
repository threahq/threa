import type { Querier } from "../../../db"
import type { Pool } from "pg"
import { withClient } from "../../../db"
import type { AI, CostContext } from "@threahq/agent-runtime"
import { logger } from "../../../lib/logger"
import { ContextIntents, ContextRefKinds, type ContextRef, type ContextRefKind } from "@threahq/types"
import { HttpError } from "../../../lib/errors"
import { MessageRepository } from "../../messaging"
import { StreamRepository } from "../../streams"
import { ContextBagRepository } from "./repository"
import { SummaryRepository } from "./summary-repository"
import { assertRefAccess, canonicalRefKey, fetchRef, getIntentConfig } from "./registry"
import { CONTEXT_VIEWPORT_GONE } from "./resolvers/viewport-resolver"
import { diffInputs } from "./diff"
import { buildSnapshot, renderDelta, renderStable } from "./render"
import { summarizeThread } from "./summarizer"
import type { LastRenderedSnapshot, RenderableMessage, ResolvedRef, StoredContextBag, SummaryInput } from "./types"

export interface ResolvedBagRef {
  kind: ContextRefKind
  streamId: string
  conversationId: string | null
  fromMessageId: string | null
  toMessageId: string | null
  originMessageId: string | null
  source: {
    displayName: string | null
    slug: string | null
    type: string
    itemCount: number
  }
  items: RenderableMessage[]
}

export interface ResolvedBag {
  bagId: string
  intent: StoredContextBag["intent"]
  stable: string
  delta: string
  items: RenderableMessage[]
  refs: ResolvedBagRef[]
  nextSnapshot: LastRenderedSnapshot
}

export interface ResolveBagDeps {
  pool: Pool
  ai: AI
  costContext: CostContext
}

export interface ResolveBagOptions {
  skipIfAlreadyRendered?: boolean
}

export async function resolveBagForStream(
  deps: ResolveBagDeps,
  streamId: string,
  options?: ResolveBagOptions
): Promise<ResolvedBag | null> {
  const { pool, ai, costContext } = deps

  const phase1 = await withClient(pool, async (db) => {
    const bag = await ContextBagRepository.findByStream(db, costContext.workspaceId, streamId)
    if (!bag) return null

    if (options?.skipIfAlreadyRendered && bag.lastRendered !== null) {
      return "already-rendered" as const
    }

    const config = getIntentConfig(bag.intent)
    const resolveds: ResolvedRef[] = []
    const goneRefs: ContextRef[] = []
    for (const ref of bag.refs) {
      if (!config.supportedKinds.includes(ref.kind)) {
        logger.warn({ intent: bag.intent, kind: ref.kind }, "context-bag: unsupported ref kind for intent, skipping")
        continue
      }
      if (!(await canCreatorRead(db, bag.createdBy, bag.workspaceId, ref))) {
        logger.info(
          { workspaceId: bag.workspaceId, streamId, refKind: ref.kind, refStreamId: ref.streamId },
          "context-bag: dropping ref the creator can no longer read"
        )
        continue
      }
      try {
        const part = await fetchRef(db, bag.workspaceId, ref, { intent: bag.intent })
        resolveds.push({ ref, ...part })
      } catch (err) {
        if (!(err instanceof HttpError && err.code === CONTEXT_VIEWPORT_GONE)) throw err
        logger.warn(
          { workspaceId: bag.workspaceId, streamId, refStreamId: ref.streamId },
          "context-bag: viewport snapshot no longer resolves"
        )
        goneRefs.push(ref)
      }
    }

    const refStreamIds = [...new Set(resolveds.map((r) => r.sourceStreamId))]
    const [sourceStreams, itemCounts] = refStreamIds.length
      ? await Promise.all([
          StreamRepository.findByIds(db, bag.workspaceId, refStreamIds),
          MessageRepository.countByStreams(db, bag.workspaceId, refStreamIds),
        ])
      : [[], new Map<string, number>()]
    const streamById = new Map(sourceStreams.map((s) => [s.id, s]))

    return { bag, config, resolveds, goneRefs, streamById, itemCounts }
  })

  if (!phase1 || phase1 === "already-rendered") return null

  const { bag, config, resolveds, goneRefs, streamById, itemCounts } = phase1

  const stableParts: string[] = []
  const deltaParts: string[] = []
  const allItems: RenderableMessage[] = []
  const groupedRefs: ResolvedBagRef[] = []
  const nextItems: SummaryInput[] = []
  let nextTail: string | null = null

  const isWindowedIntent = bag.intent === ContextIntents.DISCUSS_THREAD || bag.intent === ContextIntents.ASIDE

  for (const resolved of resolveds) {
    const inlineSize = resolved.items.reduce((acc, m) => acc + m.contentMarkdown.length, 0)
    const refKey = canonicalRefKey(resolved.ref)

    let summaryText: string | undefined
    if (inlineSize > config.inlineCharThreshold && resolved.items.length > 0) {
      summaryText = await loadOrCreateSummary({
        pool,
        ai,
        costContext,
        workspaceId: bag.workspaceId,
        refKind: resolved.ref.kind,
        refKey,
        fingerprint: resolved.fingerprint,
        inputs: resolved.inputs,
        items: resolved.items,
      })
    }

    const stable = renderStable({
      preamble: config.systemPreamble,
      inlineItems: summaryText ? undefined : resolved.items,
      summaryText,
      refLabel: refKey,
      focalMessageId: resolved.focalMessageId,
      viewport: resolved.viewport,
    })
    stableParts.push(stable)

    const diff = diffInputs(resolved.inputs, bag.lastRendered)
    const currentByMessageId = new Map<string, RenderableMessage>(resolved.items.map((item) => [item.messageId, item]))
    const delta = renderDelta({ diff, currentByMessageId })
    if (delta) deltaParts.push(delta)

    allItems.push(...resolved.items)
    nextItems.push(...resolved.inputs)
    if (resolved.tailMessageId) nextTail = resolved.tailMessageId

    const sourceStream = streamById.get(resolved.sourceStreamId)
    const totalCount = itemCounts.get(resolved.sourceStreamId) ?? 0
    const ref = resolved.ref
    groupedRefs.push({
      kind: ref.kind,
      streamId: resolved.sourceStreamId,
      conversationId: ref.kind === ContextRefKinds.CONVERSATION ? ref.conversationId : null,
      fromMessageId: ref.kind === ContextRefKinds.THREAD ? (ref.fromMessageId ?? null) : null,
      toMessageId: ref.kind === ContextRefKinds.THREAD ? (ref.toMessageId ?? null) : null,
      originMessageId: ref.kind === ContextRefKinds.VIEWPORT ? null : (ref.originMessageId ?? null),
      source: {
        displayName: sourceStream?.displayName ?? null,
        slug: sourceStream?.slug ?? null,
        type: sourceStream?.type ?? "thread",
        itemCount: isWindowedIntent ? resolved.items.length : totalCount,
      },
      items: resolved.items,
    })
  }

  for (const ref of goneRefs) {
    stableParts.push(
      renderStable({
        preamble: config.systemPreamble,
        refLabel: canonicalRefKey(ref),
        notice: VIEWPORT_GONE_NOTICE,
      })
    )
  }

  return {
    bagId: bag.id,
    intent: bag.intent,
    stable: stableParts.join("\n\n"),
    delta: deltaParts.join("\n\n"),
    items: allItems,
    refs: groupedRefs,
    nextSnapshot: buildSnapshot(nextItems, nextTail),
  }
}

const VIEWPORT_GONE_NOTICE =
  "The snapshot of what was on screen when this aside was opened is no longer available: every message it " +
  "captured has since been deleted. Say so if the user refers to what they were looking at; fetch what you " +
  "need with `get_stream_messages` instead of guessing."

async function canCreatorRead(db: Querier, userId: string, workspaceId: string, ref: ContextRef): Promise<boolean> {
  try {
    await assertRefAccess(db, ref, userId, workspaceId)
    return true
  } catch (err) {
    if (err instanceof HttpError && err.status === 403) return false
    throw err
  }
}

export async function loadOrCreateSummary(params: {
  pool: Pool
  ai: AI
  costContext: CostContext
  workspaceId: string
  refKind: ContextRefKind
  refKey: string
  fingerprint: string
  inputs: SummaryInput[]
  items: RenderableMessage[]
}): Promise<string> {
  const { pool, ai, costContext, workspaceId, refKind, refKey, fingerprint, inputs, items } = params

  const cached = await SummaryRepository.find(pool, { workspaceId, refKind, refKey, fingerprint })
  if (cached) return cached.summaryText

  const { text, model } = await summarizeThread({ ai, costContext }, { refKey, items })

  const stored = await SummaryRepository.upsert(pool, {
    workspaceId,
    refKind,
    refKey,
    fingerprint,
    inputs,
    summaryText: text,
    model,
  })
  return stored.summaryText
}

export async function persistSnapshot(
  db: Querier,
  workspaceId: string,
  bagId: string,
  snapshot: LastRenderedSnapshot
): Promise<void> {
  await ContextBagRepository.updateLastRendered(db, workspaceId, bagId, snapshot)
}
