import type { CallTransferPhase } from "@threahq/types"
import type { CallMode, PublishedTrackKind } from "@/calls/config"
import type { MediaPermissionErrorKind } from "@/calls/media-permissions"
import type { PeerTransportStats } from "@/calls/media-transport"
import type { DesktopSurface } from "./call-prefs-store"

export type CallPhase = "idle" | "joining" | "connected" | "reconnecting"

export type CallSurfaceMode = "min" | "compact" | "standard" | "full"

export interface CallPublishedTrack {
  kind: PublishedTrackKind
  trackName: string
  publicationId?: string
  transportGeneration?: number
}

export interface CallRosterParticipant {
  userId: string
  participantStatus: "joined" | "left" | "removed"
  endpointId: string | null
  connectionStatus: "connected" | "reconnecting" | "closed" | null
  mediaState: { muted?: boolean; cameraOn?: boolean }
  publishedTracks: CallPublishedTrack[]
  cfSessionId?: string | null
  epoch?: number | null
  mediaIncarnation?: string | null
  transportCapability?: string | null
}

export interface CallDeviceState {
  inputs: MediaDeviceInfo[]
  outputs: MediaDeviceInfo[]
  cameras: MediaDeviceInfo[]
  selectedInputId: string | null
  selectedOutputId: string | null
  selectedCameraId: string | null
  facingMode: "user" | "environment" | null
}

export interface CallLocalState {
  muted: boolean
  cameraOn: boolean
  devices: CallDeviceState
  speakingLevel: number
}

export interface CallDiagnostics {
  mediaTransport?: "sfu" | "p2p"
  transfer?: {
    phase: CallTransferPhase
    source: "sfu" | "p2p"
    target: "sfu" | "p2p"
    failureCode: string | null
    recoveryCode: string | null
  } | null
  candidateType?: RTCIceCandidateType | null
  bytesSent?: number
  bytesReceived?: number
  directBytesSent?: number
  directBytesReceived?: number
  relayBytesSent?: number
  relayBytesReceived?: number
  unknownBytesSent?: number
  unknownBytesReceived?: number
  peers?: PeerTransportStats[]
  rttMs: number | null
  packetLoss: number | null
  qualityLimitation: "none" | "cpu" | "bandwidth" | "other" | null
}

export interface CallCaptureErrorInfo {
  code: "capture_failed" | "capture_rollback_failed"
  kind: MediaPermissionErrorKind
  message: string
}

export type DisplacedCallReason = "taken_over" | "ended_while_away" | "connection_lost"

export interface DisplacedCall {
  callId: string
  workspaceId: string
  streamId: string
  mode: CallMode
  reason: DisplacedCallReason
}

export interface CallState {
  phase: CallPhase
  surfaceMode: CallSurfaceMode
  desktopSurfaceOverride: DesktopSurface | null
  connectedAt: number | null
  callId: string | null
  workspaceId: string | null
  streamId: string | null
  chatAnchorId: string | null
  mode: CallMode | null
  roster: CallRosterParticipant[]
  rosterVersion: number
  local: CallLocalState
  activeElsewhere: boolean
  displacedCall: DisplacedCall | null
  confirmPending: boolean
  diagnostics: CallDiagnostics
  captureError: CallCaptureErrorInfo | null
  mediaEpoch: number
}

const EMPTY_DEVICES: CallDeviceState = {
  inputs: [],
  outputs: [],
  cameras: [],
  selectedInputId: null,
  selectedOutputId: null,
  selectedCameraId: null,
  facingMode: null,
}

function idleState(): CallState {
  return {
    phase: "idle",
    surfaceMode: "min",
    desktopSurfaceOverride: null,
    connectedAt: null,
    callId: null,
    workspaceId: null,
    streamId: null,
    chatAnchorId: null,
    mode: null,
    roster: [],
    rosterVersion: 0,
    local: { muted: false, cameraOn: false, devices: EMPTY_DEVICES, speakingLevel: 0 },
    activeElsewhere: false,
    displacedCall: null,
    confirmPending: false,
    diagnostics: { rttMs: null, packetLoss: null, qualityLimitation: null },
    captureError: null,
    mediaEpoch: 0,
  }
}

let state: CallState = idleState()
const listeners = new Set<() => void>()

let hangupRef: (() => void) | null = null

function emit(): void {
  for (const listener of listeners) listener()
}

function setState(next: CallState): void {
  state = next
  emit()
}

export function getCallState(): CallState {
  return state
}

export function registerCallHangup(hangup: () => void): () => void {
  hangupRef = hangup
  return () => {
    if (hangupRef === hangup) hangupRef = null
  }
}

export function setCallPhase(phase: CallPhase): void {
  if (state.phase === phase) return
  const connectedAt = phase === "connected" ? (state.connectedAt ?? Date.now()) : state.connectedAt
  setState({ ...state, phase, connectedAt })
}

export function setCallSurfaceMode(surfaceMode: CallSurfaceMode): void {
  if (state.surfaceMode === surfaceMode) return
  setState({ ...state, surfaceMode })
}

export function setDesktopSurfaceOverride(desktopSurfaceOverride: DesktopSurface | null): void {
  if (state.desktopSurfaceOverride === desktopSurfaceOverride) return
  setState({ ...state, desktopSurfaceOverride })
}

export function setCallSession(args: {
  callId: string
  workspaceId: string
  streamId: string
  mode: CallMode
  chatAnchorId?: string | null
}): void {
  const { chatAnchorId = null, ...session } = args
  setState({ ...state, ...session, chatAnchorId, phase: "joining", connectedAt: null, displacedCall: null })
}

export function setCallRoster(roster: CallRosterParticipant[], rosterVersion: number): void {
  setState({ ...state, roster, rosterVersion })
}

export function patchCallLocal(patch: Partial<CallLocalState>): void {
  setState({ ...state, local: { ...state.local, ...patch } })
}

export function setCallSpeakingLevel(level: number): void {
  if (state.local.speakingLevel === level) return
  setState({ ...state, local: { ...state.local, speakingLevel: level } })
}

export function setCallDevices(devices: CallDeviceState): void {
  setState({ ...state, local: { ...state.local, devices } })
}

export function setCallDiagnostics(diagnostics: CallDiagnostics): void {
  setState({ ...state, diagnostics })
}

export function setCallActiveElsewhere(activeElsewhere: boolean): void {
  if (state.activeElsewhere === activeElsewhere) return
  setState({ ...state, activeElsewhere })
}

export function setDisplacedCall(displacedCall: DisplacedCall | null): void {
  if (state.displacedCall === displacedCall) return
  setState({ ...state, displacedCall })
}

export function setCallConfirmPending(confirmPending: boolean): void {
  if (state.confirmPending === confirmPending) return
  setState({ ...state, confirmPending })
}

export function setCallCaptureError(captureError: CallCaptureErrorInfo | null): void {
  if (state.captureError === captureError) return
  setState({ ...state, captureError })
}

export function bumpCallMediaEpoch(): void {
  setState({ ...state, mediaEpoch: state.mediaEpoch + 1 })
}

export function clearCallState(): void {
  setState(idleState())
}

export function resetCallStoreCache(): void {
  hangupRef?.()
  setState(idleState())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function subscribeCall(listener: () => void): () => void {
  return subscribe(listener)
}
