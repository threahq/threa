import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_NAME_MAX_LENGTH } from "@threahq/types"

export interface GithubImportSource {
  kind: "github_folder" | "github_file"
  owner: string
  repo: string
  refAndPath: string | null
  ref?: string
  path?: string
}

export interface UrlImportSource {
  kind: "url"
  url: string
}

export type EmojiImportSource = GithubImportSource | UrlImportSource

export type EmojiPackSource =
  | { kind: GithubImportSource["kind"]; owner: string; repo: string; ref: string; path: string }
  | UrlImportSource

export function toEmojiPackSource(source: EmojiImportSource): EmojiPackSource {
  if (source.kind === "url") return { kind: source.kind, url: source.url }
  if (source.ref === undefined || source.path === undefined) throw new Error("Emoji import source was never read")
  return { kind: source.kind, owner: source.owner, repo: source.repo, ref: source.ref, path: source.path }
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/
const REPO_PATTERN = /^[A-Za-z0-9._-]+$/

export function parseEmojiImportSource(input: string): EmojiImportSource | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  if (url.username || url.password) return null
  if (url.hostname !== "github.com") return { kind: "url", url: url.href }
  if (url.protocol !== "https:" || url.port) return null

  let segments: string[]
  try {
    segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("/"))) return null
  const [owner, repo, marker, ...rest] = segments
  if (!owner || !repo || !OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo)) return null
  if (marker === undefined) return { kind: "github_folder", owner, repo, refAndPath: null }
  if (marker === "tree" && rest.length > 0) return { kind: "github_folder", owner, repo, refAndPath: rest.join("/") }
  if ((marker === "blob" || marker === "raw") && rest.length > 1) {
    return { kind: "github_file", owner, repo, refAndPath: rest.join("/") }
  }
  return null
}

const IMAGE_EXTENSIONS = new Set([
  ...CUSTOM_EMOJI_ACCEPTED_MIME_TYPES.map((type) => type.slice("image/".length)),
  "jpg",
])

export function isImportableImagePath(path: string): boolean {
  const dot = path.lastIndexOf(".")
  return dot > path.lastIndexOf("/") && IMAGE_EXTENSIONS.has(path.slice(dot + 1).toLowerCase())
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1)
}

export function dirname(path: string): string {
  return path.slice(0, Math.max(path.lastIndexOf("/"), 0))
}

export function assignImportNames(bases: string[], isTaken: (name: string) => boolean): string[] {
  const given = new Set<string>()
  const free = (name: string) => name.length > 0 && !isTaken(name) && !given.has(name)
  return bases.map((base) => {
    let name = base
    for (let n = 2; !free(name); n++) {
      const suffix = String(n)
      name = base.slice(0, CUSTOM_EMOJI_NAME_MAX_LENGTH - suffix.length) + suffix
    }
    given.add(name)
    return name
  })
}
