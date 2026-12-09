import { SHARE_TARGET_CACHE } from "./sw-messages"

const META_KEY = "/_share/meta"
const UNCLAIMED_KEY = "/_share/unclaimed"

function ownedCacheName(owner: string): string {
  return `${SHARE_TARGET_CACHE}:${owner}`
}

function fileKey(stashId: string, index: number): string {
  return `/_share/file/${stashId}/${index}`
}

export interface ShareStashMeta {
  title: string | null
  text: string | null
  url: string | null
  fileCount: number
  owner: string
  stashId: string
}

export interface ShareMeta {
  title: string | null
  text: string | null
  url: string | null
  hasFiles: boolean
}

export type ShareTargetRead = { kind: "none" } | { kind: "unclaimed" } | { kind: "shared"; meta: ShareMeta }

export interface StashShareTargetInput {
  title: string | null
  text: string | null
  url: string | null
  files: File[]
  owner: string | null
}

export async function stashShareTarget(input: StashShareTargetInput): Promise<void> {
  if (!input.owner) {
    const cache = await caches.open(SHARE_TARGET_CACHE)
    await cache.put(UNCLAIMED_KEY, new Response("1"))
    return
  }

  const cache = await caches.open(ownedCacheName(input.owner))
  const stashId = crypto.randomUUID()
  let fileCount = 0
  for (const file of input.files) {
    await cache.put(
      fileKey(stashId, fileCount),
      new Response(file, {
        headers: {
          "Content-Type": file.type,
          "X-Filename": encodeURIComponent(file.name),
          "X-Size": String(file.size),
        },
      })
    )
    fileCount++
  }

  const meta: ShareStashMeta = {
    title: input.title,
    text: input.text,
    url: input.url,
    fileCount,
    owner: input.owner,
    stashId,
  }
  await cache.put(META_KEY, new Response(JSON.stringify(meta)))
}

function asText(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

async function matchMeta(cache: Cache): Promise<ShareStashMeta | null> {
  const response = await cache.match(META_KEY)
  if (!response) return null
  const raw = (await response.json()) as Partial<ShareStashMeta> | null
  if (!raw || typeof raw.owner !== "string" || raw.owner.length === 0) return null
  if (typeof raw.stashId !== "string" || raw.stashId.length === 0) return null
  return {
    title: asText(raw.title),
    text: asText(raw.text),
    url: asText(raw.url),
    fileCount: typeof raw.fileCount === "number" ? raw.fileCount : 0,
    owner: raw.owner,
    stashId: raw.stashId,
  }
}

export async function readShareStash(expectedOwner: string | null): Promise<ShareTargetRead> {
  try {
    if (!expectedOwner) return { kind: "none" }
    const cache = await caches.open(ownedCacheName(expectedOwner))
    const meta = await matchMeta(cache)
    if (!meta) {
      const unclaimed = await caches.open(SHARE_TARGET_CACHE)
      return (await unclaimed.match(UNCLAIMED_KEY)) ? { kind: "unclaimed" } : { kind: "none" }
    }
    if (!expectedOwner || meta.owner !== expectedOwner) return { kind: "none" }
    return {
      kind: "shared",
      meta: { title: meta.title, text: meta.text, url: meta.url, hasFiles: meta.fileCount > 0 },
    }
  } catch {
    return { kind: "none" }
  }
}

export async function readShareStashFiles(expectedOwner: string | null): Promise<File[]> {
  try {
    if (!expectedOwner) return []
    const cache = await caches.open(ownedCacheName(expectedOwner))
    const meta = await matchMeta(cache)
    if (!meta || meta.owner !== expectedOwner) return []

    const files: File[] = []
    for (let i = 0; i < meta.fileCount; i++) {
      const fileResponse = await cache.match(fileKey(meta.stashId, i))
      if (!fileResponse) continue
      const blob = await fileResponse.blob()
      const rawFilename = fileResponse.headers.get("X-Filename")
      files.push(new File([blob], rawFilename ? decodeURIComponent(rawFilename) : `file-${i}`, { type: blob.type }))
    }

    const settled = await matchMeta(cache)
    if (!settled || settled.owner !== expectedOwner || settled.stashId !== meta.stashId) return []
    return files
  } catch {
    return []
  }
}

export async function clearShareStash(expectedOwner: string | null): Promise<void> {
  if (!expectedOwner) return
  try {
    await caches.delete(ownedCacheName(expectedOwner))
  } catch {}
}
