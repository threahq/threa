/**
 * File extensions supported by AWS MediaConvert as input.
 */
export const VIDEO_EXTENSIONS = [
  ".3g2",
  ".3gp",
  ".asf",
  ".avi",
  ".f4v",
  ".flv",
  ".mkv",
  ".mov",
  ".mp4",
  ".mpeg",
  ".mpg",
  ".mxf",
  ".webm",
  ".wmv",
] as const

/**
 * Falls back to extension matching when the MIME type isn't video/*, since
 * browser/upload MIME detection is inconsistent across video formats.
 */
export function isVideoAttachment(mimeType: string, filename: string): boolean {
  if (mimeType.startsWith("video/")) {
    return true
  }
  if (mimeType.startsWith("audio/")) {
    return false
  }

  const lowerFilename = filename.toLowerCase()
  return VIDEO_EXTENSIONS.some((ext) => lowerFilename.endsWith(ext))
}

const THIRTY_MINUTES_MS = 30 * 60 * 1000
const ONE_GIB = 1024 * 1024 * 1024

/** Age after which a transcode job is considered stuck: 30 min plus 30 min per GiB of source */
export function videoTranscodeMaxAgeMs(sizeBytes: number): number {
  return THIRTY_MINUTES_MS + THIRTY_MINUTES_MS * (sizeBytes / ONE_GIB)
}

/** Delay between MediaConvert status check polls (10 seconds) */
export const VIDEO_TRANSCODE_CHECK_DELAY_MS = 10_000
