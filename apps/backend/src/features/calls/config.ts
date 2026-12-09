export const CALL_STATUSES = ["active", "empty_grace", "ended"] as const
export type CallStatus = (typeof CALL_STATUSES)[number]

export const CALL_MODES = ["video", "audio_only"] as const
export type CallMode = (typeof CALL_MODES)[number]

export type { CallMediaTransport } from "@threahq/types"

export const CALL_P2P_THRESHOLD = 6
export const CALL_TRANSPORT_DOWNSHIFT_MS = 30_000
export const CALL_ADMISSION_RETRY_AFTER_MS = 500
export const CALL_POLICY_SWEEP_BATCH_SIZE = 100
export const CALL_TRANSFER_RECOVERY_TIMEOUT_MS = 30_000

export const CALL_ENDED_REASONS = ["completed", "reaped"] as const
export type CallEndedReason = (typeof CALL_ENDED_REASONS)[number]

export const CALL_INVITATION_STATUSES = [
  "ringing",
  "accepted",
  "declined",
  "busy",
  "expired",
  "cancelled",
  "superseded",
] as const
export type CallInvitationStatus = (typeof CALL_INVITATION_STATUSES)[number]

export const CALL_PARTICIPANT_STATUSES = ["joined", "left", "removed"] as const
export type CallParticipantStatus = (typeof CALL_PARTICIPANT_STATUSES)[number]

export const CALL_ENDPOINT_STATUSES = ["connected", "reconnecting", "closed"] as const
export type CallEndpointStatus = (typeof CALL_ENDPOINT_STATUSES)[number]

export const PUBLISHED_TRACK_KINDS = ["mic", "camera", "share_video", "share_audio"] as const
export type PublishedTrackKind = (typeof PUBLISHED_TRACK_KINDS)[number]

export interface PublishedTrack {
  kind: PublishedTrackKind
  trackName: string
  publicationId?: string
  transportGeneration?: number
}

export interface MediaState {
  muted?: boolean
  cameraOn?: boolean
}

export const CALL_SWEEP_INTERVAL_MS = 15_000

export const EMPTY_GRACE_MS = 45_000

export const ENDPOINT_LEASE_TTL_MS = 45_000

export const INVITATION_TTL_MS = 45_000

export const CALL_PRODUCT_CAP = 50

export const CALL_SOCKET_RATE_BURST = 40
export const CALL_SOCKET_RATE_REFILL_PER_SEC = 10

export const CALL_P2P_SIGNAL_RATE_BURST = 240
export const CALL_P2P_SIGNAL_RATE_REFILL_PER_SEC = 60
