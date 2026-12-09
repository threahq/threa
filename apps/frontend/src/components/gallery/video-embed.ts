import type { GitHubPreview, LinearPreview, VideoPreview, VideoPreviewProvider } from "@threahq/types"

export function isVideoPreview(
  preview: GitHubPreview | LinearPreview | VideoPreview | null | undefined
): preview is VideoPreview {
  return !!preview && preview.type === "video"
}

export function buildEmbedPlaybackSrc(embedUrl: string, provider: VideoPreviewProvider): string {
  try {
    const url = new URL(embedUrl)
    if (provider === "twitch") {
      url.searchParams.set("autoplay", "true")
      url.searchParams.set("parent", window.location.hostname)
    } else {
      url.searchParams.set("autoplay", "1")
    }
    return url.toString()
  } catch {
    return embedUrl
  }
}

export function videoPlaybackSrc(preview: VideoPreview): string {
  return buildEmbedPlaybackSrc(preview.embedUrl, preview.provider)
}
