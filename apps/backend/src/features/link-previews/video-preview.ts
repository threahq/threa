import type { VideoPreview, VideoPreviewProvider } from "@threahq/types"
import { VideoPreviewProviders, VideoPreviewTypes } from "@threahq/types"
import { MAX_TITLE_LENGTH } from "./config"
import type { UpdateLinkPreviewParams } from "./repository"

const DEFAULT_VIDEO_ASPECT_RATIO = 16 / 9

const VIDEO_PREVIEW_TTL_MS = 24 * 60 * 60 * 1000

export interface VideoProviderMatch {
  provider: VideoPreviewProvider
  videoId: string
  embedUrl: string
}

export interface VideoMetaSource {
  title: string | null
  posterUrl: string | null
  authorName: string | null
  width: number | null
  height: number | null
  siteName: string | null
  faviconUrl: string | null
}

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/
const VIMEO_ID = /^\d+$/
const LOOM_ID = /^[A-Za-z0-9]{16,64}$/
const TWITCH_VOD_ID = /^\d+$/
const TWITCH_CLIP_SLUG = /^[A-Za-z0-9_-]+$/

function stripWww(hostname: string): string {
  return hostname.replace(/^www\./, "").replace(/^m\./, "")
}

function detectYouTube(url: URL, host: string): VideoProviderMatch | null {
  let id: string | undefined
  if (host === "youtu.be") {
    id = url.pathname.split("/").filter(Boolean)[0]
  } else if (host === "youtube.com" || host === "music.youtube.com") {
    if (url.pathname === "/watch") {
      id = url.searchParams.get("v") ?? undefined
    } else {
      const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([^/]+)/)
      id = match?.[1]
    }
  }
  if (!id || !YOUTUBE_ID.test(id)) return null
  return {
    provider: VideoPreviewProviders.YOUTUBE,
    videoId: id,
    embedUrl: `https://www.youtube-nocookie.com/embed/${id}`,
  }
}

function detectVimeo(url: URL, host: string): VideoProviderMatch | null {
  if (host !== "vimeo.com" && host !== "player.vimeo.com") return null
  const segments = url.pathname.split("/").filter(Boolean)
  let id: string | undefined
  if (segments.length === 1) id = segments[0]
  else if (segments[0] === "video" && segments.length === 2) id = segments[1]
  else if (segments[0] === "channels" && segments.length === 3) id = segments[2]
  else if (segments[0] === "groups" && segments[2] === "videos" && segments.length === 4) id = segments[3]
  if (!id || !VIMEO_ID.test(id)) return null
  return { provider: VideoPreviewProviders.VIMEO, videoId: id, embedUrl: `https://player.vimeo.com/video/${id}` }
}

function detectLoom(url: URL, host: string): VideoProviderMatch | null {
  if (host !== "loom.com") return null
  const match = url.pathname.match(/^\/(?:share|embed)\/([^/]+)/)
  const id = match?.[1]
  if (!id || !LOOM_ID.test(id)) return null
  return { provider: VideoPreviewProviders.LOOM, videoId: id, embedUrl: `https://www.loom.com/embed/${id}` }
}

function detectTwitch(url: URL, host: string): VideoProviderMatch | null {
  if (host === "clips.twitch.tv") {
    const slug = url.searchParams.get("clip") ?? url.pathname.split("/").filter(Boolean).pop()
    if (!slug || slug === "embed" || !TWITCH_CLIP_SLUG.test(slug)) return null
    return {
      provider: VideoPreviewProviders.TWITCH,
      videoId: slug,
      embedUrl: `https://clips.twitch.tv/embed?clip=${slug}`,
    }
  }
  if (host !== "twitch.tv") return null
  const segments = url.pathname.split("/").filter(Boolean)
  if (segments[0] === "videos" && segments[1] && TWITCH_VOD_ID.test(segments[1])) {
    return {
      provider: VideoPreviewProviders.TWITCH,
      videoId: segments[1],
      embedUrl: `https://player.twitch.tv/?video=${segments[1]}`,
    }
  }
  if (segments[1] === "clip" && segments[2] && TWITCH_CLIP_SLUG.test(segments[2])) {
    const slug = segments[2]
    return {
      provider: VideoPreviewProviders.TWITCH,
      videoId: slug,
      embedUrl: `https://clips.twitch.tv/embed?clip=${slug}`,
    }
  }
  return null
}

export function detectVideoProvider(rawUrl: string): VideoProviderMatch | null {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    return null
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null
  const host = stripWww(url.hostname.toLowerCase())

  return detectYouTube(url, host) ?? detectVimeo(url, host) ?? detectLoom(url, host) ?? detectTwitch(url, host) ?? null
}

export function buildVideoPreviewParams(
  match: VideoProviderMatch,
  url: string,
  meta: VideoMetaSource,
  fetchedAt: string
): UpdateLinkPreviewParams {
  const aspectRatio =
    meta.width && meta.height && meta.height > 0 ? meta.width / meta.height : DEFAULT_VIDEO_ASPECT_RATIO
  const title = meta.title?.slice(0, MAX_TITLE_LENGTH) ?? null

  const preview: VideoPreview = {
    type: VideoPreviewTypes.VIDEO,
    url,
    provider: match.provider,
    videoId: match.videoId,
    embedUrl: match.embedUrl,
    posterUrl: meta.posterUrl,
    aspectRatio,
    title,
    authorName: meta.authorName,
    fetchedAt,
  }

  return {
    title,
    description: null,
    imageUrl: meta.posterUrl,
    faviconUrl: meta.faviconUrl,
    siteName: meta.siteName,
    contentType: "video",
    previewType: VideoPreviewTypes.VIDEO,
    previewData: preview,
    status: "completed",
    expiresAt: new Date(Date.now() + VIDEO_PREVIEW_TTL_MS),
  }
}
