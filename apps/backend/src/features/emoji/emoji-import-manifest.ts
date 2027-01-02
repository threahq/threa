import { CORE_SCHEMA, load } from "js-yaml"

export const EMOJI_MANIFEST_MAX_BYTES = 1024 * 1024
export const FOLDER_MANIFEST_NAMES = ["pack.json", "emoji.txt"] as const

export interface ManifestEntry {
  name: string
  src: string
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseStructured(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    try {
      return load(text, { schema: CORE_SCHEMA })
    } catch {
      return undefined
    }
  }
}

function stringMap(map: JsonRecord, skip: (src: string) => boolean = () => false): ManifestEntry[] | null {
  const entries: ManifestEntry[] = []
  for (const [name, src] of Object.entries(map)) {
    if (typeof src !== "string") return null
    if (!skip(src)) entries.push({ name, src })
  }
  return entries
}

function emojipacksList(list: unknown[]): ManifestEntry[] | null {
  const entries: ManifestEntry[] = []
  for (const entry of list) {
    if (!isRecord(entry) || typeof entry.name !== "string" || typeof entry.src !== "string") return null
    entries.push({ name: entry.name, src: entry.src })
  }
  return entries
}

function emojiTxt(text: string): ManifestEntry[] | null {
  const entries: ManifestEntry[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith("#")) continue
    const [name, src] = line.split(",").map((part) => part.trim())
    if (!name || !src) return null
    entries.push({ name, src })
  }
  return entries
}

const isSlackAlias = (src: string) => src.startsWith("alias:")

export function parseEmojiManifest(text: string, filename: string): ManifestEntry[] | null {
  if (/\.txt$/i.test(filename)) return emojiTxt(text)
  const data = parseStructured(text)
  if (!isRecord(data)) return null
  if (Array.isArray(data.emojis)) return emojipacksList(data.emojis)
  if (isRecord(data.files)) return stringMap(data.files)
  if (isRecord(data.emoji)) return stringMap(data.emoji, isSlackAlias)
  if (Object.keys(data).length === 0) return null
  return stringMap(data, isSlackAlias)
}

export type ManifestBase = { kind: "repo"; dir: string } | { kind: "url"; url: string }

export type ManifestTarget = { kind: "repo"; paths: string[] } | { kind: "url"; url: string } | { kind: "refused" }

const REFUSED: ManifestTarget = { kind: "refused" }

function httpTarget(src: string, base?: string): ManifestTarget {
  let url: URL
  try {
    url = new URL(src, base)
  } catch {
    return REFUSED
  }
  const isHttp = url.protocol === "http:" || url.protocol === "https:"
  return isHttp && !url.username && !url.password ? { kind: "url", url: url.href } : REFUSED
}

function normaliseRepoPath(path: string): string | null {
  const segments: string[] = []
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue
    if (segment === "..") {
      if (segments.length === 0) return null
      segments.pop()
      continue
    }
    segments.push(segment)
  }
  return segments.length > 0 ? segments.join("/") : null
}

export function resolveManifestSrc(src: string, base: ManifestBase): ManifestTarget {
  if (base.kind === "url") return httpTarget(src, base.url)
  if (src.startsWith("//")) return httpTarget(`https:${src}`)
  if (URL.canParse(src)) return httpTarget(src)
  const inRepo = (ref: string) => normaliseRepoPath(ref.startsWith("/") ? ref : `${base.dir}/${ref}`)
  const paths = [inRepo(src), inRepo(referencePath(src))].filter((path): path is string => path !== null)
  return paths.length > 0 ? { kind: "repo", paths: [...new Set(paths)] } : REFUSED
}

function referencePath(src: string): string {
  const path = src.split(/[?#]/, 1)[0]
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}
