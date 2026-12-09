export const CALL_MODES = ["video", "audio_only"] as const
export type CallMode = (typeof CALL_MODES)[number]

export const PUBLISHED_TRACK_KINDS = ["mic", "camera", "share_video", "share_audio"] as const
export type PublishedTrackKind = (typeof PUBLISHED_TRACK_KINDS)[number]

export const ENDPOINT_LEASE_TTL_MS = 45_000

export const LEASE_RENEW_FRACTION = 1 / 3

export function leaseRenewIntervalMs(leaseTtlMs: number): number {
  return Math.max(1_000, Math.floor(leaseTtlMs * LEASE_RENEW_FRACTION))
}

export interface PublishLayer {
  maxHeight: number
  maxFramerate: number
  maxBitrate: number
}

export const CAMERA_PUBLISH_LADDER: readonly PublishLayer[] = [
  { maxHeight: 720, maxFramerate: 30, maxBitrate: 1_500_000 },
  { maxHeight: 480, maxFramerate: 30, maxBitrate: 700_000 },
  { maxHeight: 360, maxFramerate: 20, maxBitrate: 350_000 },
  { maxHeight: 180, maxFramerate: 15, maxBitrate: 150_000 },
] as const

export const WATCHDOG_SAMPLE_MS = 3_000
export const WATCHDOG_HEALTHY_SAMPLES_TO_UPGRADE = 4

export const PULL_RETRY_DELAY_MS = 2_000
export const PULL_RETRY_MAX_ATTEMPTS = 3

export const AUDIO_CAPTURE_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
}

export const VIDEO_CAPTURE_CONSTRAINTS: MediaTrackConstraints = {
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30 },
}
