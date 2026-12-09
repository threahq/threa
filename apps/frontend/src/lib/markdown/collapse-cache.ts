import { useSyncExternalStore } from "react"
import { db } from "@/db"
import { composeBlockCollapseKey, type MarkdownBlockKind } from "./markdown-block-context"

const BLOCK_COLLAPSE_LS_KEY = "threa:blockCollapse:v1"
const LINK_PREVIEW_LS_KEY = "threa:linkPreviewExpand:v1"

type BlockCollapseValue = boolean | { collapsed: boolean; memberIds: string[] }
const blockCollapse = new Map<string, BlockCollapseValue>()
const linkPreviewExpand = new Map<string, boolean>()

const blockListeners = new Set<() => void>()
const linkPreviewListeners = new Set<() => void>()

let blockHydrated = false
let linkPreviewHydrated = false
let hydrationPromise: Promise<void> | null = null
let blockVersion = 0

function notify(set: Set<() => void>) {
  if (set === blockListeners) blockVersion++
  for (const listener of set) listener()
}

function readPersistedMap(key: string): Record<string, unknown> | null {
  if (typeof localStorage === "undefined") return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null
    return parsed as Record<string, unknown>
  } catch {
    return null
  }
}

function writePersistedMap(key: string, map: Map<string, boolean> | Map<string, BlockCollapseValue>): void {
  if (typeof localStorage === "undefined") return
  try {
    localStorage.setItem(key, JSON.stringify(Object.fromEntries(map)))
  } catch {}
}

function hydrateFromLocalStorageSync(): void {
  const blocks = readPersistedMap(BLOCK_COLLAPSE_LS_KEY)
  const previews = readPersistedMap(LINK_PREVIEW_LS_KEY)
  if (blocks !== null) blockHydrated = true
  if (previews !== null) linkPreviewHydrated = true
  if (blocks) {
    for (const [key, stored] of Object.entries(blocks)) {
      const value = decodeBlockCollapse(key, stored)
      if (value !== undefined) blockCollapse.set(key, value)
    }
  }

  if (previews) {
    for (const [k, v] of Object.entries(previews)) {
      if (typeof v === "boolean") {
        linkPreviewExpand.set(k, v)
      }
    }
  }
}

hydrateFromLocalStorageSync()

export function hydrateCollapseCache(): Promise<void> {
  if (blockHydrated && linkPreviewHydrated) return Promise.resolve()
  if (hydrationPromise) return hydrationPromise
  hydrationPromise = (async () => {
    try {
      const blocks = blockHydrated ? [] : await db.markdownBlockCollapse.toArray()
      const previews = linkPreviewHydrated ? [] : await db.linkPreviewCollapse.toArray()
      let blockChanged = false
      for (const row of blocks) {
        if (!blockCollapse.has(row.id)) {
          const value = decodeBlockCollapse(row.id, "memberIds" in row ? row : row.collapsed)
          if (value === undefined) continue
          blockCollapse.set(row.id, value)
          blockChanged = true
        }
      }
      let previewChanged = false
      for (const row of previews) {
        if (!linkPreviewExpand.has(row.id)) {
          linkPreviewExpand.set(row.id, row.expanded)
          previewChanged = true
        }
      }
      if (blockChanged) writePersistedMap(BLOCK_COLLAPSE_LS_KEY, blockCollapse)
      if (previewChanged) writePersistedMap(LINK_PREVIEW_LS_KEY, linkPreviewExpand)
    } catch {
    } finally {
      blockHydrated = true
      linkPreviewHydrated = true
      notify(blockListeners)
      notify(linkPreviewListeners)
    }
  })()
  return hydrationPromise
}

function validMemberIds(value: unknown): string[] | undefined {
  return Array.isArray(value) &&
    value.length > 1 &&
    value.every((id) => typeof id === "string" && id.length > 0) &&
    new Set(value).size === value.length
    ? value
    : undefined
}

function decodeBlockCollapse(key: string, value: unknown): BlockCollapseValue | undefined {
  if (typeof value === "boolean") return value
  if (typeof value !== "object" || value === null) return undefined
  if (!("collapsed" in value) || typeof value.collapsed !== "boolean" || !("memberIds" in value)) return undefined

  const memberIds = validMemberIds(value.memberIds)
  if (!memberIds || composeBlockCollapseKey(memberIds[0], "run", "head") !== key) return undefined
  return { collapsed: value.collapsed, memberIds }
}

export function getRunCollapseMembers(key: string): readonly string[] | undefined {
  const value = blockCollapse.get(key)
  return typeof value === "object" && composeBlockCollapseKey(value.memberIds[0], "run", "head") === key
    ? value.memberIds
    : undefined
}

export function setBlockCollapse(
  key: string,
  messageId: string,
  kind: MarkdownBlockKind,
  collapsed: boolean,
  memberIds?: string[]
): void {
  const members = kind === "run" ? validMemberIds(memberIds) : undefined
  blockCollapse.set(key, members ? { collapsed, memberIds: members } : collapsed)
  writePersistedMap(BLOCK_COLLAPSE_LS_KEY, blockCollapse)
  notify(blockListeners)
  db.markdownBlockCollapse
    .put({
      id: key,
      messageId,
      kind,
      collapsed,
      ...(members ? { memberIds: members } : {}),
      updatedAt: Date.now(),
    })
    .catch(() => {})
}

export function setLinkPreviewExpand(key: string, messageId: string, previewId: string, expanded: boolean): void {
  linkPreviewExpand.set(key, expanded)
  notify(linkPreviewListeners)
  writePersistedMap(LINK_PREVIEW_LS_KEY, linkPreviewExpand)
  db.linkPreviewCollapse
    .put({
      id: key,
      messageId,
      previewId,
      expanded,
      updatedAt: Date.now(),
    })
    .catch(() => {})
}

function subscribeBlock(callback: () => void): () => void {
  blockListeners.add(callback)
  return () => {
    blockListeners.delete(callback)
  }
}

function subscribeLinkPreview(callback: () => void): () => void {
  linkPreviewListeners.add(callback)
  return () => {
    linkPreviewListeners.delete(callback)
  }
}

export function useBlockCollapseStore(key: string | null): boolean | undefined {
  return useSyncExternalStore(
    subscribeBlock,
    () => (key ? getBlockCollapse(key) : undefined),
    () => undefined
  )
}

export function getBlockCollapse(key: string): boolean | undefined {
  const value = blockCollapse.get(key)
  return typeof value === "object" ? value.collapsed : value
}

export function useBlockCollapseVersion(): number {
  return useSyncExternalStore(
    subscribeBlock,
    () => blockVersion,
    () => 0
  )
}

export function useLinkPreviewExpandStore(key: string | null): boolean | undefined {
  return useSyncExternalStore(
    subscribeLinkPreview,
    () => (key ? linkPreviewExpand.get(key) : undefined),
    () => undefined
  )
}

export function __resetCollapseCacheForTests(): void {
  blockCollapse.clear()
  linkPreviewExpand.clear()
  blockListeners.clear()
  linkPreviewListeners.clear()
  blockHydrated = false
  linkPreviewHydrated = false
  hydrationPromise = null
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(BLOCK_COLLAPSE_LS_KEY)
      localStorage.removeItem(LINK_PREVIEW_LS_KEY)
    } catch {}
  }
}
