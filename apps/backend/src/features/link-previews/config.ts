import { threaFetchUserAgent } from "@threahq/types"
import { readCorsAllowedOrigins } from "../../lib/env"

export const MAX_PREVIEWS_PER_MESSAGE = 5

export const FETCH_TIMEOUT_MS = 10_000

export const FETCH_USER_AGENT = threaFetchUserAgent("Link Preview")

export const MAX_HTML_BYTES = 512 * 1024

export const MAX_DESCRIPTION_LENGTH = 500

export const MAX_TITLE_LENGTH = 300

export function getAppOrigins(): string[] {
  return readCorsAllowedOrigins()
}

export const OEMBED_PROVIDERS: ReadonlyArray<{ pattern: RegExp; endpoint: string }> = [
  { pattern: /^https?:\/\/(?:www\.)?youtube\.com\/watch/, endpoint: "https://www.youtube.com/oembed" },
  { pattern: /^https?:\/\/youtu\.be\//, endpoint: "https://www.youtube.com/oembed" },
  { pattern: /^https?:\/\/(?:www\.)?vimeo\.com\/\d+/, endpoint: "https://vimeo.com/api/oembed.json" },
  { pattern: /^https?:\/\/(?:www\.)?loom\.com\/share\//, endpoint: "https://www.loom.com/v1/oembed" },
  {
    pattern: /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/[^/]+\/status\/\d+/,
    endpoint: "https://publish.twitter.com/oembed",
  },
]

export const FAVICON_TTL_MS = 30 * 24 * 60 * 60 * 1000

export const FAVICON_RETRY_TTL_MS = 24 * 60 * 60 * 1000

export const MAX_FAVICON_BYTES = 256 * 1024

export const SVG_FAVICON_SIZE = 64

export const FAVICON_FETCH_TIMEOUT_MS = 5_000
