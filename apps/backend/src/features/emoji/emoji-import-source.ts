import { CUSTOM_EMOJI_ACCEPTED_MIME_TYPES, CUSTOM_EMOJI_NAME_MAX_LENGTH, emojiNameFromFilename } from "@threahq/types"

export interface GithubImportSource {
  kind: "github"
  owner: string
  repo: string
  /** Everything after `/tree/`: a ref that may itself hold slashes, then the folder path. */
  refAndPath: string | null
  /** Set once the source is read. */
  ref?: string
  path?: string
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/
const REPO_PATTERN = /^[A-Za-z0-9._-]+$/

/** `https://github.com/{owner}/{repo}` or `…/tree/{ref}/{path}`; null for anything else. */
export function parseEmojiImportSource(input: string): GithubImportSource | null {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  if (url.protocol !== "https:" || url.hostname !== "github.com" || url.username || url.password || url.port) {
    return null
  }
  let segments: string[]
  try {
    segments = url.pathname.split("/").filter(Boolean).map(decodeURIComponent)
  } catch {
    return null
  }
  const [owner, repo, marker, ...rest] = segments
  if (!owner || !repo || !OWNER_PATTERN.test(owner) || !REPO_PATTERN.test(repo) || repo === "." || repo === "..") {
    return null
  }
  if (marker === undefined) return { kind: "github", owner, repo, refAndPath: null }
  if (marker !== "tree" || rest.length === 0) return null
  return { kind: "github", owner, repo, refAndPath: rest.join("/") }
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

/**
 * The name each file is suggested under, in order. A name that is empty, taken, or already given to an
 * earlier file gets the smallest number from 2 that frees it, its base shortened to stay within the limit.
 */
export function assignImportNames(filenames: string[], isTaken: (name: string) => boolean): string[] {
  const given = new Set<string>()
  const free = (name: string) => name.length > 0 && !isTaken(name) && !given.has(name)
  return filenames.map((filename) => {
    const base = emojiNameFromFilename(filename)
    let name = base
    for (let n = 2; !free(name); n++) {
      const suffix = String(n)
      name = base.slice(0, CUSTOM_EMOJI_NAME_MAX_LENGTH - suffix.length) + suffix
    }
    given.add(name)
    return name
  })
}
