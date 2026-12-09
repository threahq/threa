import type { JSONContent } from "@threahq/types"
import type { SharedMessageAttrs } from "@/components/editor/shared-message-extension"
import type { DraftAttachment } from "@/db"
import { workspaceScopedKey } from "@/lib/workspace-scoped-key"

export interface ShareHandoffEntry {
  attrs: SharedMessageAttrs
  expiresAt: number
}

export interface PlaintextShareHandoffEntry {
  markdown: string
  attrs: SharedMessageAttrs
  expiresAt: number
}

export interface ContentHandoffEntry {
  content: JSONContent[]
  attachments: DraftAttachment[]
  expiresAt: number
}

export type PendingShareHandoff =
  | { kind: "pointer"; attrs: SharedMessageAttrs }
  | { kind: "plaintext"; markdown: string; attrs: SharedMessageAttrs }
  | { kind: "content"; content: JSONContent[]; attachments: DraftAttachment[] }

export interface ShareHandoffBatch {
  ids: readonly number[]
  handoffs: readonly PendingShareHandoff[]
}

type QueuedShareHandoff =
  | ({ queueId: number; kind: "pointer" } & ShareHandoffEntry)
  | ({ queueId: number; kind: "plaintext" } & PlaintextShareHandoffEntry)
  | ({ queueId: number; kind: "content" } & ContentHandoffEntry)

const HANDOFF_TTL_MS = 5 * 60 * 1000

let nextQueueId = 0
const cache = new Map<string, QueuedShareHandoff[]>()
const listeners = new Map<string, Set<() => void>>()
const openers = new Map<string, Set<() => void>>()
const draining = new Set<string>()
const deliveryResolvers = new Map<number, (delivered: boolean) => void>()

function settleDelivery(queueId: number, delivered: boolean): void {
  const resolve = deliveryResolvers.get(queueId)
  if (!resolve) return
  deliveryResolvers.delete(queueId)
  resolve(delivered)
}

function notify(key: string): void {
  const subs = listeners.get(key)
  if (subs) {
    for (const listener of subs) listener()
    return
  }
  const [open] = openers.get(key) ?? []
  open?.()
}

function subscribeIn(subscribers: Map<string, Set<() => void>>, key: string, listener: () => void): () => void {
  let subs = subscribers.get(key)
  if (!subs) {
    subs = new Set()
    subscribers.set(key, subs)
  }
  subs.add(listener)
  return () => {
    const set = subscribers.get(key)
    if (!set) return
    set.delete(listener)
    if (set.size === 0) subscribers.delete(key)
  }
}

function liveQueue(key: string): QueuedShareHandoff[] {
  const queued = cache.get(key)
  if (!queued) return []
  const now = Date.now()
  for (let index = queued.length - 1; index >= 0; index--) {
    if (queued[index].expiresAt < now) {
      settleDelivery(queued[index].queueId, false)
      queued.splice(index, 1)
    }
  }
  if (queued.length === 0) cache.delete(key)
  return queued
}

function consumeKind(key: string, kind: QueuedShareHandoff["kind"]): QueuedShareHandoff | null {
  const queued = liveQueue(key)
  const index = queued.findIndex((entry) => entry.kind === kind)
  if (index < 0) return null
  const [entry] = queued.splice(index, 1)
  if (queued.length === 0) cache.delete(key)
  return entry
}

function peekKind(key: string, kind: QueuedShareHandoff["kind"]): QueuedShareHandoff | null {
  return liveQueue(key).find((entry) => entry.kind === kind) ?? null
}

export function queueShareHandoff(workspaceId: string, targetStreamId: string, attrs: SharedMessageAttrs): void {
  const key = workspaceScopedKey(workspaceId, targetStreamId)
  const queued = cache.get(key) ?? []
  queued.push({ queueId: ++nextQueueId, kind: "pointer", attrs, expiresAt: Date.now() + HANDOFF_TTL_MS })
  cache.set(key, queued)
  notify(key)
}

export function queuePlaintextShareHandoff(
  workspaceId: string,
  targetStreamId: string,
  markdown: string,
  attrs: SharedMessageAttrs
): void {
  const key = workspaceScopedKey(workspaceId, targetStreamId)
  const queued = cache.get(key) ?? []
  queued.push({
    queueId: ++nextQueueId,
    kind: "plaintext",
    markdown,
    attrs,
    expiresAt: Date.now() + HANDOFF_TTL_MS,
  })
  cache.set(key, queued)
  notify(key)
}

export function queueContentHandoff(
  workspaceId: string,
  target: string,
  content: JSONContent[],
  attachments: DraftAttachment[] = []
): { delivered: Promise<boolean> } {
  const key = workspaceScopedKey(workspaceId, target)
  const queued = cache.get(key) ?? []
  const queueId = ++nextQueueId
  const delivered = new Promise<boolean>((resolve) => deliveryResolvers.set(queueId, resolve))
  queued.push({ queueId, kind: "content", content, attachments, expiresAt: Date.now() + HANDOFF_TTL_MS })
  cache.set(key, queued)
  notify(key)
  return { delivered }
}

export function settleShareHandoffBatch(batch: ShareHandoffBatch, delivered: boolean): void {
  for (const queueId of batch.ids) settleDelivery(queueId, delivered)
}

export function consumePlaintextShareHandoff(
  workspaceId: string,
  targetStreamId: string
): PlaintextShareHandoffEntry | null {
  const entry = consumeKind(workspaceScopedKey(workspaceId, targetStreamId), "plaintext")
  if (!entry || entry.kind !== "plaintext") return null
  return { markdown: entry.markdown, attrs: entry.attrs, expiresAt: entry.expiresAt }
}

export function peekPlaintextShareHandoff(
  workspaceId: string,
  targetStreamId: string
): PlaintextShareHandoffEntry | null {
  const entry = peekKind(workspaceScopedKey(workspaceId, targetStreamId), "plaintext")
  if (!entry || entry.kind !== "plaintext") return null
  return { markdown: entry.markdown, attrs: entry.attrs, expiresAt: entry.expiresAt }
}

export function peekShareHandoffBatch(workspaceId: string, target: string): ShareHandoffBatch | null {
  const queued = liveQueue(workspaceScopedKey(workspaceId, target))
  if (queued.length === 0) return null
  return {
    ids: queued.map((entry) => entry.queueId),
    handoffs: queued.map((entry) => {
      if (entry.kind === "pointer") return { kind: "pointer", attrs: entry.attrs }
      if (entry.kind === "content") return { kind: "content", content: entry.content, attachments: entry.attachments }
      return { kind: "plaintext", markdown: entry.markdown, attrs: entry.attrs }
    }),
  }
}

export function acknowledgeShareHandoffBatch(workspaceId: string, target: string, batch: ShareHandoffBatch): void {
  const key = workspaceScopedKey(workspaceId, target)
  const queued = cache.get(key)
  if (!queued) return
  const acknowledged = new Set(batch.ids)
  const remaining = queued.filter((entry) => !acknowledged.has(entry.queueId))
  if (remaining.length > 0) cache.set(key, remaining)
  else cache.delete(key)
}

export function subscribeShareHandoff(workspaceId: string, target: string, listener: () => void): () => void {
  return subscribeIn(listeners, workspaceScopedKey(workspaceId, target), listener)
}

export function subscribeShareHandoffOpener(workspaceId: string, target: string, open: () => void): () => void {
  return subscribeIn(openers, workspaceScopedKey(workspaceId, target), open)
}

export function hasShareHandoffTaker(workspaceId: string, target: string): boolean {
  const key = workspaceScopedKey(workspaceId, target)
  return listeners.has(key) || openers.has(key)
}

export function claimShareHandoffDrain(workspaceId: string, target: string): ((passOn?: boolean) => void) | null {
  const key = workspaceScopedKey(workspaceId, target)
  if (draining.has(key)) return null
  draining.add(key)
  let held = true
  return (passOn = false) => {
    if (!held) return
    held = false
    draining.delete(key)
    if (passOn && liveQueue(key).length > 0) notify(key)
  }
}

export function consumeShareHandoff(workspaceId: string, targetStreamId: string): SharedMessageAttrs | null {
  const entry = consumeKind(workspaceScopedKey(workspaceId, targetStreamId), "pointer")
  return entry?.kind === "pointer" ? entry.attrs : null
}

export function peekShareHandoff(workspaceId: string, targetStreamId: string): SharedMessageAttrs | null {
  const entry = peekKind(workspaceScopedKey(workspaceId, targetStreamId), "pointer")
  return entry?.kind === "pointer" ? entry.attrs : null
}

export function resetShareHandoffStoreCache(): void {
  for (const queueId of [...deliveryResolvers.keys()]) settleDelivery(queueId, false)
  cache.clear()
  listeners.clear()
  openers.clear()
  draining.clear()
}

export function __resetShareHandoffStoreForTesting(): void {
  resetShareHandoffStoreCache()
}
