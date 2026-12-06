import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_NAME_MAX_LENGTH } from "@threahq/types"

/** A folder of a repository (`github_folder`), or a manifest or image file in one (`github_file`). */
export interface GithubImportSource {
  kind: "github_folder" | "github_file"
  owner: string
  repo: string
  /** Everything after `/tree/`, `/blob/` or `/raw/`: a ref that may itself hold slashes, then the path. */
  refAndPath: string | null
  /** Set once the source is read. */
  ref?: string
  path?: string
}

/** A manifest or image file on any host, only ever requested through the URL guard. */
export interface UrlImportSource {
  kind: "url"
  url: string
}

export type EmojiImportSource = GithubImportSource | UrlImportSource

/** A read import's source as its emoji keep it: the same pack always reads the same, whatever link named it. */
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

/**
 * `https://github.com/{owner}/{repo}` or `…/tree/{ref}/{path}` (a folder), `…/blob/{ref}/{path}` or
 * `…/raw/{ref}/{path}` (a manifest or image in the repository), or any other http(s) URL (a manifest or image
 * elsewhere); null for anything else.
 */
export function parseEmojiImportSource(input: string): EmojiImportSource | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null
  // The link is stored and shown back, so one that carries credentials is never accepted.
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

/**
 * The name each image is suggested under, in order, from the name its source gives it. A name that is empty,
 * taken, or already given to an earlier image gets the smallest number from 2 that frees it, its base
 * shortened to stay within the limit.
 */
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
