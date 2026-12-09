import { callPublicationsMatch, type CallMediaTransport, type CallTransportTransfer } from "@threahq/types"
import { io } from "socket.io-client"
import { api, ApiError } from "@/api/client"
import { getCachedWsConfig } from "@/lib/cached-ws-config"
import { callMediaIncarnationId, callTransferIdempotencyKey } from "@/lib/ids"
import { setDictationExternalHold } from "@/contexts/dictation-coordinator-context"
import { isIosWebKit } from "@/lib/platform"
import {
  setCallSession,
  setCallPhase,
  setCallRoster,
  patchCallLocal,
  setCallSpeakingLevel,
  setCallDevices,
  setCallDiagnostics,
  setCallActiveElsewhere,
  setDisplacedCall,
  setCallConfirmPending,
  setCallCaptureError,
  bumpCallMediaEpoch,
  clearCallState,
  registerCallHangup,
  getCallState,
  type CallRosterParticipant,
  type CallDeviceState,
  type DisplacedCallReason,
} from "@/stores/call-store"
import { recordCallLifecycleEvent, type CallLifecycleKind } from "./lifecycle-log"
import { classifyMediaError } from "./media-permissions"
import { createCallMediaSession, type CallMediaSession } from "./media-session"
import { P2pMeshTransport } from "./p2p-mesh-transport"
import { MediaTransportCoordinator } from "./media-transport-coordinator"
import {
  CloudflareSfuTransport,
  peerTrackRefKey,
  type MediaTransport,
  type PeerDescriptor,
  type PeerTrackRef,
  type PeerTransportStats,
  type RemoteTrackEvent,
} from "./media-transport"
import {
  ENDPOINT_LEASE_TTL_MS,
  leaseRenewIntervalMs,
  WATCHDOG_SAMPLE_MS,
  WATCHDOG_HEALTHY_SAMPLES_TO_UPGRADE,
  PULL_RETRY_DELAY_MS,
  PULL_RETRY_MAX_ATTEMPTS,
  CAMERA_PUBLISH_LADDER,
  AUDIO_CAPTURE_CONSTRAINTS,
  VIDEO_CAPTURE_CONSTRAINTS,
  type CallMode,
} from "./config"

interface StartCallResponse {
  call: {
    id: string
    workspaceId: string
    streamId: string
    mode: CallMode
    mediaTransport: "sfu" | "p2p"
    transportGeneration: number
  }
  created: boolean
  participant: { id: string }
  endpoint: { id: string }
  chatAnchorId: string | null
  rosterVersion: number
  roster: CallRosterParticipant[]
  transfer?: CallTransportTransfer | null
}

interface JoinAckData {
  endpointId: string
  epoch: number
  rosterVersion: number
  roster: CallRosterParticipant[]
  leaseTtlMs: number
  mediaTransport: "sfu" | "p2p"
  transportGeneration: number
  transfer?: CallTransportTransfer | null
}

type Ack<T> = { ok: boolean; error?: string; code?: string; data?: T }

interface RosterEvent {
  callId: string
  rosterVersion: number
  roster: CallRosterParticipant[]
  transfer?: CallTransportTransfer | null
}

export class CallStartCancelledError extends Error {
  constructor() {
    super("Call start cancelled")
    this.name = "CallStartCancelledError"
  }
}

export class CallCaptureError extends Error {
  readonly code: "capture_failed" | "capture_rollback_failed"
  constructor(code: "capture_failed" | "capture_rollback_failed", cause?: unknown) {
    super(
      code === "capture_rollback_failed"
        ? "Recapture failed and the prior capture could not be restored"
        : "Recapture failed"
    )
    this.name = "CallCaptureError"
    this.code = code
    if (cause !== undefined) (this as { cause?: unknown }).cause = cause
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface CallSocket {
  connected: boolean
  emit(event: string, payload: unknown, ack?: (result: unknown) => void): void
  on(event: string, handler: (...args: unknown[]) => void): void
  off(event: string, handler: (...args: unknown[]) => void): void
  disconnect(): void
}

interface WakeLockLike {
  release(): Promise<void>
  released: boolean
}

export interface CallManagerDeps {
  startCallRest(args: {
    workspaceId: string
    streamId: string
    mode: CallMode
    mediaIncarnation: string
    expectedCallId?: string
    takeover?: boolean
    transferCapability?: "transport-transfer-v1"
  }): Promise<StartCallResponse>
  leaveCallRest(args: { workspaceId: string; callId: string }): Promise<void>
  getCallSnapshot?(args: { workspaceId: string; callId: string }): Promise<StartCallResponse>
  requestTransportTransfer?(args: {
    workspaceId: string
    callId: string
    endpointId: string
    target: CallMediaTransport
    idempotencyKey: string
  }): Promise<{ transfer?: CallTransportTransfer | null }>
  acknowledgeTransferReady?(args: {
    workspaceId: string
    callId: string
    body: unknown
  }): Promise<{ transfer?: CallTransportTransfer | null }>
  acknowledgeTransferSwitched?(args: {
    workspaceId: string
    callId: string
    body: unknown
  }): Promise<{ transfer?: CallTransportTransfer | null }>
  acknowledgeTransferRestored?(args: {
    workspaceId: string
    callId: string
    body: unknown
  }): Promise<{ transfer?: CallTransportTransfer | null }>
  connectSocket(workspaceId: string): CallSocket | null
  createTransport(args: {
    workspaceId: string
    callId: string
    socket: CallSocket
    mediaTransport: "sfu" | "p2p"
    transportGeneration: number
  }): MediaTransport
  acquireUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>
  createAudioContext(): AudioContext | null
  enumerateDevices(): Promise<MediaDeviceInfo[]>
  locks: LockManager | null
  requestWakeLock(): Promise<WakeLockLike | null>
  mintIncarnation(): string
  createMediaSession(): CallMediaSession | null
  singleActiveCapture: boolean
}

interface PullEntry {
  ref: PeerTrackRef
}

interface CallSession {
  gen: number
  callId: string
  workspaceId: string
  streamId: string
  mode: CallMode
  mediaIncarnation: string
  endpointId: string
  endpointEpoch: number
  leaseTtlMs: number
  rosterVersion: number
  transfer: CallTransportTransfer | null
  transferChain: Promise<void>
  transferRetryTimer: ReturnType<typeof setTimeout> | null
  transferRetryAttempts: number
  transferStepFailed: boolean
  transport: MediaTransport
  mediaTransport: "sfu" | "p2p"
  transportGeneration: number
  socket: CallSocket
  socketHandlers: Array<{ event: string; handler: (...args: unknown[]) => void }>
  micTrack: MediaStreamTrack | null
  cameraTrack: MediaStreamTrack | null
  micStream: MediaStream | null
  captureConstraints: { constraints: MediaStreamConstraints; camera: boolean } | null
  audioContext: AudioContext | null
  analyser: AnalyserNode | null
  pulled: Map<string, PullEntry>
  pullAttempts: Map<string, number>
  pullRetryTimer: ReturnType<typeof setTimeout> | null
  remoteAudioEls: Map<string, HTMLAudioElement>
  remoteAudioRefs: Map<string, PeerTrackRef>
  videoStreams: Map<string, MediaStream>
  remoteVideoRefs: Map<string, PeerTrackRef>
  cameraLayer: number
  healthySamples: number
  peerCameraLayers: Map<string, number>
  peerHealthySamples: Map<string, number>
  leaseTimer: ReturnType<typeof setInterval> | null
  watchdogTimer: ReturnType<typeof setInterval> | null
  watchdogSample: Promise<void>
  meterRaf: number | null
  wakeLock: WakeLockLike | null
  releaseLock: (() => void) | null
  suspendedSinceRenew: boolean
  onLifecycle: (() => void) | null
  onDeviceChange: (() => void) | null
}

interface CaptureOpts {
  camera: boolean
  inputDeviceId?: string | null
  cameraDeviceId?: string | null
  facingMode?: "user" | "environment" | null
}

export interface CallController {
  startCall(params: {
    workspaceId: string
    streamId: string
    mode: CallMode
    expectedCallId?: string
    cameraOn?: boolean
    takeover?: boolean
  }): Promise<void>
  leaveCall(): Promise<void>
  setMuted(muted: boolean): void
  setCameraOn(on: boolean): Promise<void>
  switchInputDevice(deviceId: string): Promise<void>
  switchCameraDevice(deviceId: string): Promise<void>
  flipCamera(): Promise<void>
  setOutputDevice(deviceId: string): Promise<void>
  requestMediaTransport?(target: CallMediaTransport): Promise<void>
  getVideoStream(endpointId: string): MediaStream | null
  setCallTitle(title: string): void
}

export class CallManager implements CallController {
  private readonly deps: CallManagerDeps
  private session: CallSession | null = null
  private sessionGen = 0
  private starting = false
  private cancelStart = false
  private captureChain: Promise<void> = Promise.resolve()
  private unregisterHangup: (() => void) | null = null
  private mediaSession: CallMediaSession | null = null
  private callTitle: string | null = null
  private readonly audioContainer: HTMLElement | null

  constructor(deps: CallManagerDeps, audioContainer?: HTMLElement | null) {
    this.deps = deps
    this.audioContainer = audioContainer ?? null
    this.unregisterHangup = registerCallHangup(() => this.hangupSync())
  }

  isActive(): boolean {
    return this.session !== null
  }

  startCall(params: {
    workspaceId: string
    streamId: string
    mode: CallMode
    expectedCallId?: string
    cameraOn?: boolean
    takeover?: boolean
  }): Promise<void> {
    if (this.session || this.starting) throw new Error("A call is already active")
    this.starting = true
    this.cancelStart = false
    const gen = ++this.sessionGen
    return this.runStart(gen, params)
  }

  private async runStart(
    gen: number,
    params: {
      workspaceId: string
      streamId: string
      mode: CallMode
      expectedCallId?: string
      cameraOn?: boolean
      takeover?: boolean
    }
  ): Promise<void> {
    const mediaIncarnation = this.deps.mintIncarnation()
    const audioContext = this.deps.createAudioContext()
    void audioContext?.resume().catch(() => {})
    this.activateMediaSession()

    let releaseLock: (() => void) | null = null
    let socket: CallSocket | null = null
    let callId: string | null = null
    try {
      const started = await this.startAdmissionWithRetry(gen, {
        ...params,
        mediaIncarnation,
        transferCapability: "transport-transfer-v1",
      })
      callId = started.call.id
      this.assertStartLive(gen)
      const mode = started.call.mode
      setCallSession({
        callId,
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        mode,
        chatAnchorId: started.chatAnchorId,
      })
      releaseLock = await this.acquireLock(callId)
      this.assertStartLive(gen)

      socket = this.deps.connectSocket(params.workspaceId)
      if (!socket) throw new Error("Calls socket is not available")

      const join = await this.joinOverSocket(socket, {
        workspaceId: params.workspaceId,
        callId,
        mediaIncarnation,
        transportCapability: "p2p-v1",
        transferCapability: "transport-transfer-v1",
      })
      this.assertStartLive(gen)

      const sourceTransport = this.deps.createTransport({
        workspaceId: params.workspaceId,
        callId,
        socket,
        mediaTransport: join.mediaTransport,
        transportGeneration: join.transportGeneration,
      })
      const transport = new MediaTransportCoordinator(
        { transport: sourceTransport, generation: join.transportGeneration, kind: join.mediaTransport },
        (mediaTransport, transportGeneration) =>
          this.deps.createTransport({
            workspaceId: params.workspaceId,
            callId: callId!,
            socket: socket!,
            mediaTransport,
            transportGeneration,
          })
      )
      const session: CallSession = {
        gen,
        callId,
        workspaceId: params.workspaceId,
        streamId: params.streamId,
        mode,
        mediaIncarnation,
        endpointId: join.endpointId,
        endpointEpoch: join.epoch,
        leaseTtlMs: join.leaseTtlMs || ENDPOINT_LEASE_TTL_MS,
        rosterVersion: -1,
        transfer: null,
        transferChain: Promise.resolve(),
        transferRetryTimer: null,
        transferRetryAttempts: 0,
        transferStepFailed: false,
        transport,
        mediaTransport: join.mediaTransport,
        transportGeneration: join.transportGeneration,
        socket,
        socketHandlers: [],
        micTrack: null,
        cameraTrack: null,
        micStream: null,
        captureConstraints: null,
        audioContext,
        analyser: null,
        pulled: new Map(),
        pullAttempts: new Map(),
        pullRetryTimer: null,
        remoteAudioEls: new Map(),
        remoteAudioRefs: new Map(),
        videoStreams: new Map(),
        remoteVideoRefs: new Map(),
        cameraLayer: 0,
        healthySamples: 0,
        peerCameraLayers: new Map(),
        peerHealthySamples: new Map(),
        leaseTimer: null,
        watchdogTimer: null,
        watchdogSample: Promise.resolve(),
        meterRaf: null,
        wakeLock: null,
        releaseLock,
        suspendedSinceRenew: false,
        onLifecycle: null,
        onDeviceChange: null,
      }
      this.session = session

      setDictationExternalHold(true)

      this.wireTransport(session)
      this.wireSocket(session)

      const joinWithCamera = !!params.cameraOn && mode !== "audio_only"
      if (joinWithCamera) patchCallLocal({ cameraOn: true })
      await this.serializeCapture(session, async () => {
        await transport.connect({ endpointId: join.endpointId, mediaIncarnation })
        this.assertStartLive(gen)
        await this.doCaptureAndPublish(session, { camera: joinWithCamera })
      })
      this.assertStartLive(gen)
      if (joinWithCamera) this.emitState(session, { cameraOn: true })
      this.wireMediaSessionToggles(session)

      this.applyRoster(session, join.rosterVersion, join.roster, join.transfer ?? started.transfer ?? null)
      this.startLeaseTimer(session)
      this.startWatchdog(session)
      await this.acquireWakeLock(session)
      this.assertStartLive(gen)
      await this.refreshDevices()
      this.assertStartLive(gen)

      setCallPhase("connected")
    } catch (err) {
      await this.rollbackStart({ workspaceId: params.workspaceId, callId, releaseLock, socket, audioContext })
      throw err
    } finally {
      this.starting = false
    }
  }

  private async startAdmissionWithRetry(
    gen: number,
    params: Parameters<CallManagerDeps["startCallRest"]>[0]
  ): Promise<Awaited<ReturnType<CallManagerDeps["startCallRest"]>>> {
    const deadline = Date.now() + 35_000
    let attempts = 0
    let expectedCallId = params.expectedCallId
    let lastError: unknown
    while (true) {
      this.assertStartLive(gen)
      if (lastError && (attempts > 80 || Date.now() >= deadline)) throw lastError
      try {
        return await this.deps.startCallRest({ ...params, expectedCallId })
      } catch (error) {
        const details = ApiError.isApiError(error) ? error.details : undefined
        const retryable = ApiError.isApiError(error) && error.code === "CALL_TRANSPORT_PREPARING"
        const observedCallId = typeof details?.callId === "string" ? details.callId : null
        if (!retryable || !observedCallId || attempts >= 80) throw error
        if (expectedCallId && expectedCallId !== observedCallId) throw error
        expectedCallId = observedCallId
        attempts += 1
        lastError = error
        const requestedDelay = typeof details?.retryAfterMs === "number" ? details.retryAfterMs : 250
        const delay = Math.min(1000, Math.max(50, requestedDelay), Math.max(0, deadline - Date.now()))
        if (delay === 0) throw error
        await new Promise<void>((resolve, reject) => {
          const finish = () => {
            clearInterval(poll)
            resolve()
          }
          const timer = setTimeout(finish, delay)
          const poll = setInterval(() => {
            if (!this.cancelStart && gen === this.sessionGen) return
            clearTimeout(timer)
            clearInterval(poll)
            reject(new CallStartCancelledError())
          }, 25)
        })
      }
    }
  }

  private activateMediaSession(): void {
    const mediaSession = this.deps.createMediaSession()
    this.mediaSession = mediaSession
    if (!mediaSession) return
    mediaSession.activate({ title: this.callTitle ?? "Call", subtitle: "Threa" })
    mediaSession.setHandlers({
      hangup: () => void this.leaveCall(),
      toggleMicrophone: null,
      toggleCamera: null,
    })
  }

  private wireMediaSessionToggles(session: CallSession): void {
    const mediaSession = this.mediaSession
    if (!mediaSession) return
    mediaSession.setHandlers({
      hangup: () => void this.leaveCall(),
      toggleMicrophone: () => this.setMuted(!getCallState().local.muted),
      toggleCamera: session.mode === "audio_only" ? null : () => void this.setCameraOn(!getCallState().local.cameraOn),
    })
    const local = getCallState().local
    mediaSession.setMicrophoneActive(!local.muted)
    mediaSession.setCameraActive(local.cameraOn)
  }

  private releaseMediaSession(): void {
    this.mediaSession?.release()
    this.mediaSession = null
    this.callTitle = null
  }

  setCallTitle(title: string): void {
    this.callTitle = title
    this.mediaSession?.setTitle(title)
  }

  private assertStartLive(gen: number): void {
    if (this.cancelStart || gen !== this.sessionGen) throw new CallStartCancelledError()
  }

  private async rollbackStart(locals: {
    workspaceId: string
    callId: string | null
    releaseLock: (() => void) | null
    socket: CallSocket | null
    audioContext: AudioContext | null
  }): Promise<void> {
    const session = this.session
    if (session) {
      await this.emitLeave(session)
      await this.teardown()
    } else {
      locals.releaseLock?.()
      try {
        locals.socket?.disconnect()
      } catch {}
      void locals.audioContext?.close?.().catch(() => {})
      this.releaseMediaSession()
      clearCallState()
    }
    if (locals.callId) {
      await this.deps.leaveCallRest({ workspaceId: locals.workspaceId, callId: locals.callId }).catch(() => {})
    }
  }

  async rejoin(params: { workspaceId: string; streamId: string; callId: string; mode: CallMode }): Promise<void> {
    await this.startCall({
      workspaceId: params.workspaceId,
      streamId: params.streamId,
      mode: params.mode,
      expectedCallId: params.callId,
    })
  }

  async leaveCall(): Promise<void> {
    if (this.starting) {
      this.cancelStart = true
      return
    }
    const session = this.session
    if (!session) return
    this.sessionGen++
    await this.emitLeave(session)
    await this.teardown()
  }

  private sessionForGen(gen: number): CallSession | null {
    return gen === this.sessionGen ? this.session : null
  }

  setMuted(muted: boolean): void {
    const session = this.session
    if (!session) return
    if (session.micTrack) session.micTrack.enabled = !muted
    this.mediaSession?.setMicrophoneActive(!muted)
    patchCallLocal({ muted })
    this.emitState(session, { muted })
  }

  async setCameraOn(on: boolean): Promise<void> {
    const session = this.session
    if (!session) return
    if (session.mode === "audio_only") return
    await this.serializeCapture(session, async () => {
      if (on) {
        const devices = getCallState().local.devices
        await this.doCaptureAndPublish(session, {
          camera: true,
          inputDeviceId: devices.selectedInputId,
          cameraDeviceId: devices.selectedCameraId,
          facingMode: devices.facingMode,
        })
      } else if (session.cameraTrack) {
        session.cameraTrack.stop()
        session.cameraTrack = null
        await session.transport.unpublish("camera")
        this.clearVideoStream(session, session.endpointId)
      }
      this.mediaSession?.setCameraActive(on)
      patchCallLocal({ cameraOn: on })
      this.emitState(session, { cameraOn: on })
    })
  }

  async switchInputDevice(deviceId: string): Promise<void> {
    const session = this.session
    if (!session) return
    await this.serializeCapture(session, async () => {
      const devices = getCallState().local.devices
      await this.doCaptureAndPublish(session, {
        camera: session.cameraTrack != null,
        inputDeviceId: deviceId,
        cameraDeviceId: devices.selectedCameraId,
        facingMode: devices.facingMode,
      })
      patchCallLocal({ devices: { ...getCallState().local.devices, selectedInputId: deviceId } })
    })
    await this.refreshDevices()
  }

  async switchCameraDevice(deviceId: string): Promise<void> {
    const session = this.session
    if (!session) return
    if (session.mode === "audio_only") return
    const prev = getCallState().local.devices
    patchCallLocal({
      devices: { ...prev, selectedCameraId: deviceId, facingMode: null },
    })
    if (!session.cameraTrack) return
    try {
      await this.serializeCapture(session, async () => {
        await this.doCaptureAndPublish(session, {
          camera: true,
          inputDeviceId: getCallState().local.devices.selectedInputId,
          cameraDeviceId: deviceId,
        })
      })
    } catch (err) {
      patchCallLocal({
        devices: {
          ...getCallState().local.devices,
          selectedCameraId: prev.selectedCameraId,
          facingMode: prev.facingMode,
        },
      })
      throw err
    }
    await this.refreshDevices()
  }

  async flipCamera(): Promise<void> {
    const session = this.session
    if (!session) return
    if (session.mode === "audio_only") return
    const prev = getCallState().local.devices
    const facingMode: "user" | "environment" = prev.facingMode === "environment" ? "user" : "environment"
    patchCallLocal({
      devices: { ...prev, facingMode, selectedCameraId: null },
    })
    if (!session.cameraTrack) return
    try {
      await this.serializeCapture(session, async () => {
        await this.doCaptureAndPublish(session, {
          camera: true,
          inputDeviceId: getCallState().local.devices.selectedInputId,
          facingMode,
        })
      })
    } catch (err) {
      patchCallLocal({
        devices: {
          ...getCallState().local.devices,
          facingMode: prev.facingMode,
          selectedCameraId: prev.selectedCameraId,
        },
      })
      throw err
    }
    await this.refreshDevices()
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    const session = this.session
    if (!session) return
    for (const el of session.remoteAudioEls.values()) {
      const sinkable = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
      if (typeof sinkable.setSinkId === "function") await sinkable.setSinkId(deviceId).catch(() => {})
    }
    patchCallLocal({
      devices: { ...getCallState().local.devices, selectedOutputId: deviceId },
    })
  }

  async requestMediaTransport(target: CallMediaTransport): Promise<void> {
    const session = this.session
    if (!session || target === session.mediaTransport || !this.deps.requestTransportTransfer) return
    const gen = session.gen
    const response = await this.deps.requestTransportTransfer({
      workspaceId: session.workspaceId,
      callId: session.callId,
      endpointId: session.endpointId,
      target,
      idempotencyKey: callTransferIdempotencyKey(),
    })
    if (this.sessionForGen(gen) !== session || !response.transfer) return
    await this.queueTransferSnapshot(session, response.transfer)
  }

  dispose(): void {
    this.unregisterHangup?.()
    this.unregisterHangup = null
    void this.teardown()
  }

  private joinOverSocket(
    socket: CallSocket,
    args: {
      workspaceId: string
      callId: string
      mediaIncarnation: string
      transportCapability?: "p2p-v1"
      transferCapability?: "transport-transfer-v1"
    }
  ): Promise<JoinAckData> {
    return new Promise<JoinAckData>((resolve, reject) => {
      socket.emit("call:join", args, (result: unknown) => {
        const ack = result as Ack<JoinAckData>
        if (ack?.ok && ack.data) resolve(ack.data)
        else reject(new Error(ack?.code ?? ack?.error ?? "call:join failed"))
      })
    })
  }

  private wireSocket(session: CallSession): void {
    const gen = session.gen
    this.onSocket(session, "call:roster", (payload: unknown) => {
      const s = this.sessionForGen(gen)
      if (!s) return
      const evt = payload as RosterEvent
      if (evt.callId !== s.callId) return
      this.applyRoster(s, evt.rosterVersion, evt.roster, evt.transfer ?? null)
    })
    this.onSocket(session, "call:transport_transfer_changed", (payload: unknown) => {
      const s = this.sessionForGen(gen)
      const event = payload as { callId?: string; transferId?: string; version?: number }
      if (
        !s ||
        event.callId !== s.callId ||
        !this.deps.getCallSnapshot ||
        (event.transferId !== undefined &&
          typeof event.version === "number" &&
          this.holdsTransferAtOrAbove(s, event.transferId, event.version))
      )
        return
      void this.deps
        .getCallSnapshot({ workspaceId: s.workspaceId, callId: s.callId })
        .then((snapshot) => {
          if (this.sessionForGen(gen) !== s) return
          this.applyRoster(s, snapshot.rosterVersion, snapshot.roster, snapshot.transfer ?? null)
        })
        .catch(() => {})
    })
    this.onSocket(session, "call:endpoint:closed", (payload: unknown) => {
      const s = this.sessionForGen(gen)
      if (!s) return
      const evt = payload as { callId?: string; endpointId?: string }
      if (evt.callId !== s.callId || evt.endpointId !== s.endpointId) return
      void this.handleTakenOver(s, "taken_over")
    })
    this.onSocket(session, "disconnect", () => {
      if (!this.sessionForGen(gen)) return
      recordCallLifecycleEvent({ kind: "socket_disconnect" })
      if (!this.starting) setCallPhase("reconnecting")
    })
    this.onSocket(session, "connect", () => {
      if (!this.sessionForGen(gen)) return
      recordCallLifecycleEvent({ kind: "socket_connect" })
      this.joinOverSocket(session.socket, {
        workspaceId: session.workspaceId,
        callId: session.callId,
        mediaIncarnation: session.mediaIncarnation,
        transportCapability: "p2p-v1",
        transferCapability: "transport-transfer-v1",
      })
        .then((join) => {
          const s = this.sessionForGen(gen)
          if (!s) return
          if (join.endpointId !== s.endpointId) {
            recordCallLifecycleEvent({ kind: "rejoin_new_endpoint", detail: join.endpointId })
            void this.handleTakenOver(s, this.ambiguousDisplacedReason(s))
            return
          }
          recordCallLifecycleEvent({ kind: "rejoin_same_endpoint" })
          s.endpointId = join.endpointId
          s.endpointEpoch = join.epoch
          s.mediaTransport = join.mediaTransport
          s.transportGeneration = join.transportGeneration
          this.applyRoster(s, join.rosterVersion, join.roster, join.transfer ?? null)
          return s.transport.reconnect?.()
        })
        .then(() => {
          if (!this.sessionForGen(gen)) return
          if (!this.starting) setCallPhase("connected")
        })
        .catch((err: unknown) => {
          const s = this.sessionForGen(gen)
          if (!s) return
          recordCallLifecycleEvent({ kind: "rejoin_failed", detail: err instanceof Error ? err.message : undefined })
          void this.handleTakenOver(s, this.ambiguousDisplacedReason(s))
        })
    })
  }

  private onSocket(session: CallSession, event: string, handler: (...args: unknown[]) => void): void {
    session.socketHandlers.push({ event, handler })
    session.socket.on(event, handler)
  }

  private async handleTakenOver(session: CallSession, reason: DisplacedCallReason): Promise<void> {
    const displaced = {
      callId: session.callId,
      workspaceId: session.workspaceId,
      streamId: session.streamId,
      mode: session.mode,
      reason,
    }
    await this.teardown()
    setDisplacedCall(displaced)
  }

  private ambiguousDisplacedReason(session: CallSession): DisplacedCallReason {
    return session.suspendedSinceRenew ? "ended_while_away" : "connection_lost"
  }

  private applyRoster(
    session: CallSession,
    version: number,
    roster: CallRosterParticipant[],
    transfer: CallTransportTransfer | null = null
  ): void {
    const rosterChanged = version > session.rosterVersion
    const transferChanged = transfer !== null && !this.holdsTransferAtOrAbove(session, transfer.id, transfer.version)
    if (!rosterChanged && !transferChanged) return
    if (rosterChanged) {
      session.rosterVersion = version
      setCallRoster(roster, version)
      const peers = this.peerDescriptors(session, roster)
      void session.transport.syncPeers(peers, session.transportGeneration).catch(() => {})
      this.diffPulls(session, roster)
    }
    if (transferChanged && session.transport instanceof MediaTransportCoordinator) {
      void this.queueTransferSnapshot(session, transfer)
    }
  }

  private holdsTransferAtOrAbove(session: CallSession, transferId: string, version: number): boolean {
    const held = session.transfer
    if (!held || held.id !== transferId) return false
    return held.version > version || (held.version === version && !session.transferStepFailed)
  }

  private queueTransferSnapshot(session: CallSession, transfer: CallTransportTransfer): Promise<void> {
    if (transfer.target.generation < session.transportGeneration) return Promise.resolve()
    if (this.holdsTransferAtOrAbove(session, transfer.id, transfer.version)) return Promise.resolve()
    if (
      session.transfer &&
      transfer.id !== session.transfer.id &&
      transfer.target.generation <= session.transfer.target.generation
    )
      return Promise.resolve()
    session.transfer = transfer
    const run = session.transferChain.then(async () => {
      if (this.sessionForGen(session.gen) !== session || session.transfer !== transfer) return
      session.transferStepFailed = false
      const coordinator = session.transport as MediaTransportCoordinator
      coordinator.onTargetReadinessChange = () =>
        void this.queueTransferWork(session, () => this.acknowledgeTransferProgress(session))
      await coordinator.beginTransfer(transfer)
      if (this.sessionForGen(session.gen) !== session || session.transfer !== transfer) return
      if (transfer.phase === "preparing") await this.acknowledgeTargetReady(session)
      else if (transfer.phase === "committing") await this.commitTargetSelection(session)
      else if (transfer.phase === "aborting") await this.acknowledgeSourceRestored(session)
      else if (transfer.phase === "draining" || transfer.phase === "completed") {
        await coordinator.drainSource(transfer.target.generation)
        session.mediaTransport = transfer.target.transport
        session.transportGeneration = transfer.target.generation
      }
      session.transferRetryAttempts = 0
    })
    session.transferChain = run.catch((error) => this.handleTransferFailure(session, error))
    return run
  }

  private queueTransferWork(session: CallSession, work: () => Promise<void>): Promise<void> {
    const run = session.transferChain.then(async () => {
      if (this.sessionForGen(session.gen) === session) await work()
    })
    session.transferChain = run.catch((error) => this.handleTransferFailure(session, error))
    return run
  }

  private handleTransferFailure(session: CallSession, error: unknown): void {
    if (this.sessionForGen(session.gen) !== session) return
    recordCallLifecycleEvent({ kind: "pull_failed", detail: `transfer: ${describeError(error)}` })
    session.transferStepFailed = true
    const transfer = session.transfer
    if (transfer) {
      setCallDiagnostics({
        ...getCallState().diagnostics,
        transfer: {
          phase: transfer.phase,
          source: transfer.source.transport,
          target: transfer.target.transport,
          failureCode: "client_transfer_failed",
          recoveryCode: transfer.recoveryCode ?? null,
        },
      })
    }
    const getCallSnapshot = this.deps.getCallSnapshot
    if (!getCallSnapshot || session.transferRetryTimer || session.transferRetryAttempts >= 3) return
    session.transferRetryAttempts++
    session.transferRetryTimer = setTimeout(() => {
      session.transferRetryTimer = null
      if (this.sessionForGen(session.gen) !== session) return
      void getCallSnapshot({ workspaceId: session.workspaceId, callId: session.callId })
        .then((snapshot) => {
          if (this.sessionForGen(session.gen) !== session) return
          if (snapshot.transfer) void this.queueTransferSnapshot(session, snapshot.transfer)
          else this.applyRoster(session, snapshot.rosterVersion, snapshot.roster, null)
        })
        .catch((retryError) => this.handleTransferFailure(session, retryError))
    }, PULL_RETRY_DELAY_MS)
  }

  private acknowledgeTransferProgress(session: CallSession): Promise<void> {
    if (session.transfer?.phase === "aborting") return this.acknowledgeSourceRestored(session)
    if (session.transfer?.phase === "committing") return this.commitTargetSelection(session)
    return this.acknowledgeTargetReady(session)
  }

  private async acknowledgeTargetReady(session: CallSession): Promise<void> {
    const transfer = session.transfer
    if (
      !transfer ||
      transfer.phase !== "preparing" ||
      !this.deps.acknowledgeTransferReady ||
      !(session.transport instanceof MediaTransportCoordinator)
    )
      return
    const obligation = transfer.obligations.find(
      (item) =>
        item.endpointId === session.endpointId &&
        item.endpointEpoch === session.endpointEpoch &&
        item.mediaIncarnation === session.mediaIncarnation
    )
    if (
      !obligation ||
      (obligation.ownPublicationsReady &&
        callPublicationsMatch(obligation.expectedPublications, obligation.readyPublications))
    )
      return
    const transferIdentity = transfer
    const readiness = await session.transport.targetReadiness(obligation.expectedPublications)
    if (!readiness.ready || this.sessionForGen(session.gen) !== session || session.transfer !== transferIdentity) return
    const snapshot = await this.deps.acknowledgeTransferReady({
      workspaceId: session.workspaceId,
      callId: session.callId,
      body: {
        transferId: transfer.id,
        generation: transfer.target.generation,
        endpointId: session.endpointId,
        endpointEpoch: session.endpointEpoch,
        mediaIncarnation: session.mediaIncarnation,
        membershipRevision: obligation.membershipRevision,
        trackRevision: obligation.trackRevision,
        ownPublicationsReady: true,
        readyPublications: readiness.publications,
      },
    })
    if (this.sessionForGen(session.gen) !== session) return
    if (snapshot.transfer) this.applyRoster(session, session.rosterVersion, getCallState().roster, snapshot.transfer)
  }

  private async commitTargetSelection(session: CallSession): Promise<void> {
    const transfer = session.transfer
    if (!transfer || transfer.phase !== "committing" || !(session.transport instanceof MediaTransportCoordinator))
      return
    const obligation = transfer.obligations.find(
      (item) =>
        item.endpointId === session.endpointId &&
        item.endpointEpoch === session.endpointEpoch &&
        item.mediaIncarnation === session.mediaIncarnation
    )
    if (!obligation) return
    const transferIdentity = transfer
    const readiness = await session.transport.targetReadiness(obligation.expectedPublications)
    if (
      !readiness.ready ||
      this.sessionForGen(session.gen) !== session ||
      session.transfer !== transferIdentity ||
      !session.transport.commitSelection(transfer.target.generation, obligation.expectedPublications)
    )
      return
    if (obligation.switched || !this.deps.acknowledgeTransferSwitched) return
    const snapshot = await this.deps.acknowledgeTransferSwitched({
      workspaceId: session.workspaceId,
      callId: session.callId,
      body: {
        transferId: transfer.id,
        generation: transfer.target.generation,
        endpointId: session.endpointId,
        endpointEpoch: session.endpointEpoch,
        mediaIncarnation: session.mediaIncarnation,
        membershipRevision: obligation.membershipRevision,
        trackRevision: obligation.trackRevision,
      },
    })
    if (this.sessionForGen(session.gen) !== session) return
    if (snapshot.transfer) this.applyRoster(session, session.rosterVersion, getCallState().roster, snapshot.transfer)
  }

  private async acknowledgeSourceRestored(session: CallSession): Promise<void> {
    const transfer = session.transfer
    if (
      !transfer ||
      transfer.phase !== "aborting" ||
      !this.deps.acknowledgeTransferRestored ||
      !(session.transport instanceof MediaTransportCoordinator)
    )
      return
    const obligation = transfer.obligations.find(
      (item) =>
        item.endpointId === session.endpointId &&
        item.endpointEpoch === session.endpointEpoch &&
        item.mediaIncarnation === session.mediaIncarnation
    )
    if (!obligation || obligation.restoredToSource) return
    const transferIdentity = transfer
    const usable = await session.transport.restoreSourcePlayback(
      obligation.expectedPublications,
      transfer.target.generation
    )
    if (!usable || this.sessionForGen(session.gen) !== session || session.transfer !== transferIdentity) return
    const body = {
      transferId: transfer.id,
      generation: transfer.target.generation,
      endpointId: session.endpointId,
      endpointEpoch: session.endpointEpoch,
      mediaIncarnation: session.mediaIncarnation,
      membershipRevision: obligation.membershipRevision,
      trackRevision: obligation.trackRevision,
    }
    let lastError: unknown
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const snapshot = await this.deps.acknowledgeTransferRestored({
          workspaceId: session.workspaceId,
          callId: session.callId,
          body,
        })
        if (this.sessionForGen(session.gen) !== session) return
        if (snapshot.transfer)
          this.applyRoster(session, session.rosterVersion, getCallState().roster, snapshot.transfer)
        return
      } catch (error) {
        lastError = error
        if (this.sessionForGen(session.gen) !== session || session.transfer !== transferIdentity) return
      }
    }
    throw lastError
  }

  private peerDescriptors(session: CallSession, roster: CallRosterParticipant[]): PeerDescriptor[] {
    return roster.flatMap((participant) => {
      if (!participant.endpointId || participant.endpointId === session.endpointId) return []
      if (participant.connectionStatus !== "connected" && participant.connectionStatus !== "reconnecting") return []
      if (participant.epoch == null && !participant.cfSessionId) return []
      return [
        {
          endpointId: participant.endpointId,
          epoch: participant.epoch ?? 0,
          mediaIncarnation: participant.mediaIncarnation ?? null,
          publications: participant.publishedTracks.flatMap((track) => {
            const publicationId =
              track.publicationId ?? (participant.cfSessionId ? `${participant.cfSessionId}:${track.trackName}` : null)
            if (
              !publicationId ||
              (track.transportGeneration != null && track.transportGeneration !== session.transportGeneration)
            )
              return []
            return [
              {
                ref: { endpointId: participant.endpointId!, kind: track.kind, publicationId },
                providerLocator: participant.cfSessionId
                  ? { sessionId: participant.cfSessionId, trackName: track.trackName }
                  : undefined,
              },
            ]
          }),
        },
      ]
    })
  }

  private diffPulls(session: CallSession, roster: CallRosterParticipant[]): void {
    const desired = new Map<string, PullEntry>()
    for (const peer of this.peerDescriptors(session, roster)) {
      for (const { ref } of peer.publications) {
        desired.set(peerTrackRefKey(ref), { ref })
      }
    }
    for (const [key, entry] of desired) {
      if (session.pulled.has(key)) continue
      if ((session.pullAttempts.get(key) ?? 0) >= PULL_RETRY_MAX_ATTEMPTS) continue
      session.pulled.set(key, entry)
      void session.transport.pull(entry.ref).then(
        () => {
          if (session.pulled.get(key) === entry) session.pullAttempts.delete(key)
        },
        (err: unknown) => this.handlePullFailure(session, key, entry, err)
      )
    }
    for (const [key, entry] of session.pulled) {
      if (!desired.has(key)) {
        session.pulled.delete(key)
        void session.transport.stopPull(entry.ref).catch(() => {})
        this.detachRemoteAudio(session, entry.ref)
        this.detachRemoteVideo(session, entry.ref)
      }
    }
    for (const key of session.pullAttempts.keys()) {
      if (!desired.has(key)) session.pullAttempts.delete(key)
    }
  }

  private handlePullFailure(session: CallSession, key: string, entry: PullEntry, err: unknown): void {
    if (this.sessionForGen(session.gen) !== session) return
    if (session.pulled.get(key) !== entry) return
    session.pulled.delete(key)
    const attempts = (session.pullAttempts.get(key) ?? 0) + 1
    session.pullAttempts.set(key, attempts)
    recordCallLifecycleEvent({ kind: "pull_failed", detail: `attempt ${attempts}: ${describeError(err)}` })
    if (attempts >= PULL_RETRY_MAX_ATTEMPTS || session.pullRetryTimer) return
    session.pullRetryTimer = setTimeout(() => {
      session.pullRetryTimer = null
      const live = this.sessionForGen(session.gen)
      if (!live) return
      this.diffPulls(live, getCallState().roster)
    }, PULL_RETRY_DELAY_MS)
  }

  private serializeCapture(session: CallSession, fn: () => Promise<void>): Promise<void> {
    const run = this.captureChain.then(() => {
      if (this.sessionForGen(session.gen) !== session) return
      return fn()
    })
    this.captureChain = run.then(
      () => {},
      () => {}
    )
    return run
  }

  private buildCaptureConstraints(opts: CaptureOpts): MediaStreamConstraints {
    const audio: MediaTrackConstraints = opts.inputDeviceId
      ? { ...AUDIO_CAPTURE_CONSTRAINTS, deviceId: { exact: opts.inputDeviceId } }
      : AUDIO_CAPTURE_CONSTRAINTS
    if (!opts.camera) return { audio }
    return { audio, video: this.buildVideoConstraints(opts) }
  }

  private buildVideoConstraints(opts: CaptureOpts): MediaTrackConstraints {
    if (opts.cameraDeviceId) return { ...VIDEO_CAPTURE_CONSTRAINTS, deviceId: { exact: opts.cameraDeviceId } }
    if (opts.facingMode) return { ...VIDEO_CAPTURE_CONSTRAINTS, facingMode: opts.facingMode }
    return VIDEO_CAPTURE_CONSTRAINTS
  }

  private async doCaptureAndPublish(session: CallSession, opts: CaptureOpts): Promise<void> {
    const constraints = this.buildCaptureConstraints(opts)
    const prev = session.captureConstraints

    if (this.deps.singleActiveCapture) {
      this.stopCapture(session)
      let stream: MediaStream
      try {
        stream = await this.deps.acquireUserMedia(constraints)
      } catch (acquireErr) {
        if (this.sessionForGen(session.gen) !== session) throw acquireErr
        await this.rollbackCapture(session, prev, acquireErr)
        return
      }
      if (this.sessionForGen(session.gen) !== session) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      await this.publishStream(session, stream, opts.camera)
      session.captureConstraints = { constraints, camera: opts.camera }
      setCallCaptureError(null)
      return
    }

    let stream: MediaStream
    try {
      stream = await this.deps.acquireUserMedia(constraints)
    } catch (acquireErr) {
      setCallCaptureError({
        code: "capture_failed",
        kind: classifyMediaError(acquireErr).kind,
        message: describeError(acquireErr),
      })
      throw new CallCaptureError("capture_failed", acquireErr)
    }
    if (this.sessionForGen(session.gen) !== session) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    this.stopCapture(session)
    await this.publishStream(session, stream, opts.camera)
    session.captureConstraints = { constraints, camera: opts.camera }
    setCallCaptureError(null)
  }

  private async publishStream(session: CallSession, stream: MediaStream, camera: boolean): Promise<void> {
    session.micStream = stream

    const micTrack = stream.getAudioTracks()[0] ?? null
    session.micTrack = micTrack
    if (micTrack) {
      micTrack.enabled = !getCallState().local.muted
      try {
        await session.transport.publish("mic", micTrack)
      } catch (publishErr) {
        stream.getTracks().forEach((t) => t.stop())
        session.micTrack = null
        session.cameraTrack = null
        session.micStream = null
        recordCallLifecycleEvent({ kind: "publish_failed", detail: `mic: ${describeError(publishErr)}` })
        throw publishErr
      }
    }

    const cameraTrack = camera ? (stream.getVideoTracks()[0] ?? null) : null
    session.cameraTrack = cameraTrack
    if (cameraTrack) {
      try {
        await session.transport.publish("camera", cameraTrack)
        await this.applyCameraLayer(session)
        this.setVideoStream(session, session.endpointId, cameraTrack)
      } catch (publishErr) {
        cameraTrack.stop()
        session.cameraTrack = null
        this.clearVideoStream(session, session.endpointId)
        recordCallLifecycleEvent({ kind: "publish_failed", detail: `camera: ${describeError(publishErr)}` })
        await session.transport.unpublish("camera", { reason: describeError(publishErr) }).catch(() => {})
        setCallCaptureError({
          code: "capture_failed",
          kind: classifyMediaError(publishErr).kind,
          message: describeError(publishErr),
        })
        throw new CallCaptureError("capture_failed", publishErr)
      }
    } else {
      this.clearVideoStream(session, session.endpointId)
    }

    this.wireSpeakingAnalyser(session, stream)
  }

  private async rollbackCapture(
    session: CallSession,
    prev: { constraints: MediaStreamConstraints; camera: boolean } | null,
    acquireErr: unknown
  ): Promise<never> {
    this.stopCapture(session)
    if (prev) {
      try {
        const restored = await this.deps.acquireUserMedia(prev.constraints)
        if (this.sessionForGen(session.gen) === session) {
          await this.publishStream(session, restored, prev.camera)
          session.captureConstraints = prev
        } else {
          restored.getTracks().forEach((t) => t.stop())
        }
      } catch (rollbackErr) {
        setCallCaptureError({
          code: "capture_rollback_failed",
          kind: classifyMediaError(rollbackErr).kind,
          message: describeError(rollbackErr),
        })
        throw new CallCaptureError("capture_rollback_failed", rollbackErr)
      }
    }
    setCallCaptureError({
      code: "capture_failed",
      kind: classifyMediaError(acquireErr).kind,
      message: describeError(acquireErr),
    })
    throw new CallCaptureError("capture_failed", acquireErr)
  }

  private stopCapture(session: CallSession): void {
    session.micTrack?.stop()
    session.cameraTrack?.stop()
    session.micStream?.getTracks().forEach((t) => t.stop())
    session.micTrack = null
    session.cameraTrack = null
    session.micStream = null
  }

  private wireSpeakingAnalyser(session: CallSession, stream: MediaStream): void {
    const ctx = session.audioContext
    if (!ctx) return
    if (session.meterRaf !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(session.meterRaf)
      session.meterRaf = null
    }
    try {
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      source.connect(analyser)
      session.analyser = analyser
      this.runMeter(session)
    } catch {}
  }

  private runMeter(session: CallSession): void {
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : null
    if (!raf || !session.analyser) return
    const buf = new Uint8Array(session.analyser.fftSize)
    const tick = () => {
      const analyser = session.analyser
      if (!analyser || this.session !== session) return
      analyser.getByteTimeDomainData(buf)
      let sum = 0
      for (let i = 0; i < buf.length; i++) {
        const s = (buf[i] - 128) / 128
        sum += s * s
      }
      setCallSpeakingLevel(Math.min(1, Math.sqrt(sum / buf.length) * 3))
      session.meterRaf = raf(tick)
    }
    session.meterRaf = raf(tick)
  }

  private wireTransport(session: CallSession): void {
    session.transport.onRemoteTrack = (event: RemoteTrackEvent) => {
      if (this.session !== session) return
      if (!this.isCurrentRemoteRef(session, event.ref)) return
      if (event.track.kind === "audio") this.attachRemoteAudio(session, event.ref, event.track)
      else if (event.track.kind === "video") this.attachRemoteVideo(session, event.ref, event.track)
    }
    session.transport.onRemoteTrackEnded = (ref) => {
      if (this.session !== session) return
      this.detachRemoteAudio(session, ref)
      this.detachRemoteVideo(session, ref)
    }
    session.transport.onConnectionStateChange = (state) => {
      if (this.session !== session || this.starting) return
      if (state === "reconnecting") setCallPhase("reconnecting")
      else if (state === "connected") setCallPhase("connected")
    }
  }

  private isCurrentRemoteRef(session: CallSession, ref: PeerTrackRef): boolean {
    const key = peerTrackRefKey(ref)
    if (
      this.peerDescriptors(session, getCallState().roster).some((peer) =>
        peer.publications.some((publication) => peerTrackRefKey(publication.ref) === key)
      )
    )
      return true
    return (
      session.transfer?.sessions.some(
        (mediaSession) =>
          mediaSession.endpointId === ref.endpointId &&
          mediaSession.generation === session.transfer?.target.generation &&
          mediaSession.status !== "closed" &&
          mediaSession.status !== "failed" &&
          mediaSession.publishedTracks.some((published) => {
            if (published.kind !== ref.kind) return false
            const publicationId =
              published.publicationId ??
              (mediaSession.providerSessionId ? `${mediaSession.providerSessionId}:${published.trackName}` : null)
            return publicationId === ref.publicationId
          })
      ) ?? false
    )
  }

  private attachRemoteAudio(session: CallSession, ref: PeerTrackRef, track: MediaStreamTrack): void {
    if (typeof document === "undefined") return
    const key = JSON.stringify([ref.endpointId, ref.kind])
    const current = session.remoteAudioEls.get(key)
    const currentTrack = (current?.srcObject as MediaStream | null)?.getAudioTracks()[0]
    if (current && currentTrack === track) {
      session.remoteAudioRefs.set(key, ref)
      return
    }
    this.detachRemoteAudioByKey(session, key)
    const el = document.createElement("audio")
    el.autoplay = true
    el.srcObject = new MediaStream([track])
    const selectedOutput = getCallState().local.devices.selectedOutputId
    const sinkable = el as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
    if (selectedOutput && typeof sinkable.setSinkId === "function") {
      void sinkable.setSinkId(selectedOutput).catch(() => {})
    }
    const container = this.audioContainer ?? document.body
    container.appendChild(el)
    session.remoteAudioEls.set(key, el)
    session.remoteAudioRefs.set(key, ref)
    void el.play?.().catch(() => {})
  }

  private detachRemoteAudio(session: CallSession, ref: PeerTrackRef): void {
    const key = JSON.stringify([ref.endpointId, ref.kind])
    if (session.remoteAudioRefs.get(key)?.publicationId !== ref.publicationId) return
    this.detachRemoteAudioByKey(session, key)
  }

  private detachRemoteAudioByKey(session: CallSession, key: string): void {
    const el = session.remoteAudioEls.get(key)
    if (!el) return
    el.srcObject = null
    el.remove()
    session.remoteAudioEls.delete(key)
    session.remoteAudioRefs.delete(key)
  }

  private makeVideoStream(track: MediaStreamTrack): MediaStream | null {
    if (typeof MediaStream === "undefined") return null
    return new MediaStream([track])
  }

  private setVideoStream(session: CallSession, endpointId: string, track: MediaStreamTrack, ref?: PeerTrackRef): void {
    const stream = this.makeVideoStream(track)
    if (!stream) return
    session.videoStreams.set(endpointId, stream)
    if (ref) session.remoteVideoRefs.set(endpointId, ref)
    else session.remoteVideoRefs.delete(endpointId)
    bumpCallMediaEpoch()
  }

  private clearVideoStream(session: CallSession, endpointId: string): void {
    session.remoteVideoRefs.delete(endpointId)
    if (session.videoStreams.delete(endpointId)) bumpCallMediaEpoch()
  }

  private attachRemoteVideo(session: CallSession, ref: PeerTrackRef, track: MediaStreamTrack): void {
    this.setVideoStream(session, ref.endpointId, track, ref)
  }

  private detachRemoteVideo(session: CallSession, ref: PeerTrackRef): void {
    if (session.remoteVideoRefs.get(ref.endpointId)?.publicationId === ref.publicationId) {
      this.clearVideoStream(session, ref.endpointId)
    }
  }

  getVideoStream(endpointId: string): MediaStream | null {
    return this.session?.videoStreams.get(endpointId) ?? null
  }

  private startLeaseTimer(session: CallSession): void {
    const gen = session.gen
    const interval = leaseRenewIntervalMs(session.leaseTtlMs)
    session.leaseTimer = setInterval(() => {
      session.socket.emit("call:lease:renew", {}, (result: unknown) => {
        if (!this.sessionForGen(gen)) return
        const ack = result as Ack<{ leaseExpiresAt: string }>
        if (ack?.ok) {
          session.suspendedSinceRenew = false
          recordCallLifecycleEvent({ kind: "lease_renew_ok" })
        } else recordCallLifecycleEvent({ kind: "lease_renew_failed", detail: ack?.code })
        if (!ack?.ok && ack?.code === "CALL_LEASE_SUPERSEDED") {
          const s = this.sessionForGen(gen)
          if (s) void this.handleTakenOver(s, this.ambiguousDisplacedReason(s))
        }
      })
    }, interval)
  }

  private startWatchdog(session: CallSession): void {
    const gen = session.gen
    session.watchdogTimer = setInterval(() => {
      session.watchdogSample = session.watchdogSample
        .then(async () => {
          const stats = await session.transport.getStats()
          if (this.sessionForGen(gen) !== session) return
          setCallDiagnostics({
            mediaTransport: session.mediaTransport,
            transfer: session.transfer
              ? {
                  phase: session.transfer.phase,
                  source: session.transfer.source.transport,
                  target: session.transfer.target.transport,
                  failureCode: session.transfer.failureCode ?? null,
                  recoveryCode: session.transfer.recoveryCode ?? null,
                }
              : null,
            candidateType: stats.candidateType,
            bytesSent: stats.bytesSent,
            bytesReceived: stats.bytesReceived,
            directBytesSent: stats.directBytesSent,
            directBytesReceived: stats.directBytesReceived,
            relayBytesSent: stats.relayBytesSent,
            relayBytesReceived: stats.relayBytesReceived,
            unknownBytesSent: stats.unknownBytesSent,
            unknownBytesReceived: stats.unknownBytesReceived,
            peers: stats.peers,
            rttMs: stats.rttMs,
            packetLoss: stats.packetLoss,
            qualityLimitation: stats.qualityLimitation,
          })
          await this.stepCameraLayers(session, stats.qualityLimitation, stats.peers ?? [])
        })
        .catch((error) => console.warn("Call watchdog sample failed", error))
    }, WATCHDOG_SAMPLE_MS)
  }

  private async stepCameraLayers(
    session: CallSession,
    limitation: "none" | "cpu" | "bandwidth" | "other" | null,
    peers: PeerTransportStats[]
  ): Promise<void> {
    if (!session.cameraTrack) return
    if (session.mediaTransport === "p2p" && session.transport.setPeerPublishEncoding) {
      await this.stepPeerCameraLayers(session, peers)
    }
    const globallyLimited =
      limitation === "cpu" ||
      peers.some((peer) => peer.qualityLimitation === "cpu") ||
      (session.mediaTransport !== "p2p" && limitation === "bandwidth")
    if (globallyLimited) {
      session.healthySamples = 0
      if (session.cameraLayer < CAMERA_PUBLISH_LADDER.length - 1) {
        session.cameraLayer += 1
        await this.applyCameraLayer(session)
      }
      return
    }
    session.healthySamples += 1
    if (session.healthySamples >= WATCHDOG_HEALTHY_SAMPLES_TO_UPGRADE && session.cameraLayer > 0) {
      session.healthySamples = 0
      session.cameraLayer -= 1
      await this.applyCameraLayer(session)
    }
  }

  private async stepPeerCameraLayers(session: CallSession, peers: PeerTransportStats[]): Promise<void> {
    const active = new Set(peers.map((peer) => peer.endpointId))
    for (const endpointId of session.peerCameraLayers.keys()) {
      if (!active.has(endpointId)) {
        session.peerCameraLayers.delete(endpointId)
        session.peerHealthySamples.delete(endpointId)
      }
    }
    await Promise.all(
      peers.map(async (peer) => {
        let layer = session.peerCameraLayers.get(peer.endpointId) ?? 0
        const previousLayer = layer
        let healthy = session.peerHealthySamples.get(peer.endpointId) ?? 0
        if (peer.qualityLimitation === "bandwidth") {
          healthy = 0
          layer = Math.min(layer + 1, CAMERA_PUBLISH_LADDER.length - 1)
        } else {
          healthy += 1
          if (healthy >= WATCHDOG_HEALTHY_SAMPLES_TO_UPGRADE && layer > 0) {
            healthy = 0
            layer -= 1
          }
        }
        session.peerCameraLayers.set(peer.endpointId, layer)
        session.peerHealthySamples.set(peer.endpointId, healthy)
        if (layer !== previousLayer) {
          await session.transport.setPeerPublishEncoding!(peer.endpointId, "camera", {
            maxBitrate: CAMERA_PUBLISH_LADDER[layer].maxBitrate,
          })
        }
      })
    )
  }

  private async applyCameraLayer(session: CallSession): Promise<void> {
    const layer = CAMERA_PUBLISH_LADDER[session.cameraLayer]
    const track = session.cameraTrack
    if (!track) return
    try {
      await track.applyConstraints({
        height: { max: layer.maxHeight },
        frameRate: { max: layer.maxFramerate },
      })
    } catch {}
    await session.transport.setPublishEncoding("camera", { maxBitrate: layer.maxBitrate })
  }

  private installLifecycleListeners(session: CallSession): void {
    if (typeof document === "undefined") return
    const onVisibility = () => {
      if (this.session !== session) return
      const visible = document.visibilityState === "visible"
      recordCallLifecycleEvent({ kind: visible ? "visible" : "hidden" })
      if (visible && (!session.wakeLock || session.wakeLock.released)) {
        void this.deps.requestWakeLock().then((lock) => {
          if (this.session === session) session.wakeLock = lock
        })
      }
    }
    const recorder = (kind: CallLifecycleKind) => () => {
      if (this.session !== session) return
      recordCallLifecycleEvent({ kind })
    }
    const suspendRecorder = (kind: CallLifecycleKind) => () => {
      if (this.session !== session) return
      session.suspendedSinceRenew = true
      recordCallLifecycleEvent({ kind })
    }
    const bindings: Array<[EventTarget, string, () => void]> = [
      [document, "visibilitychange", onVisibility],
      [document, "freeze", suspendRecorder("freeze")],
      [document, "resume", recorder("resume")],
    ]
    if (typeof window !== "undefined") {
      bindings.push([window, "pagehide", suspendRecorder("pagehide")], [window, "pageshow", recorder("pageshow")])
    }
    for (const [target, event, handler] of bindings) target.addEventListener(event, handler)
    session.onLifecycle = () => {
      for (const [target, event, handler] of bindings) target.removeEventListener(event, handler)
    }
  }

  private async acquireWakeLock(session: CallSession): Promise<void> {
    session.wakeLock = await this.deps.requestWakeLock().catch(() => null)
    this.installLifecycleListeners(session)
    if (typeof navigator !== "undefined" && navigator.mediaDevices) {
      const onDeviceChange = () => {
        if (this.session !== session) return
        void this.refreshDevices()
      }
      navigator.mediaDevices.addEventListener("devicechange", onDeviceChange)
      session.onDeviceChange = onDeviceChange
    }
  }

  private async refreshDevices(): Promise<void> {
    const session = this.session
    if (!session) return
    const devices = await this.deps.enumerateDevices().catch(() => [] as MediaDeviceInfo[])
    const current = getCallState().local.devices
    const liveCameraId = session.cameraTrack?.getSettings?.().deviceId || null
    const next: CallDeviceState = {
      inputs: devices.filter((d) => d.kind === "audioinput"),
      outputs: devices.filter((d) => d.kind === "audiooutput"),
      cameras: devices.filter((d) => d.kind === "videoinput"),
      selectedInputId: current.selectedInputId,
      selectedOutputId: current.selectedOutputId,
      selectedCameraId: liveCameraId ?? current.selectedCameraId,
      facingMode: current.facingMode,
    }
    setCallDevices(next)
  }

  private acquireLock(callId: string): Promise<(() => void) | null> {
    const locks = this.deps.locks
    if (!locks) return Promise.resolve(null)
    const name = `call:${callId}`
    return new Promise<(() => void) | null>((resolveOuter) => {
      void locks
        .request(name, { ifAvailable: true }, (lock) => {
          if (!lock) {
            setCallActiveElsewhere(true)
            resolveOuter(null)
            return
          }
          return new Promise<void>((releaseLock) => {
            resolveOuter(() => releaseLock())
          })
        })
        .catch(() => resolveOuter(null))
    })
  }

  private emitLeave(session: CallSession): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false
      const done = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }
      try {
        session.socket.emit("call:leave", {}, () => done())
      } catch {
        done()
      }
      setTimeout(done, 2_000)
    })
  }

  private emitState(session: CallSession, state: { muted?: boolean; cameraOn?: boolean }): void {
    try {
      session.socket.emit("call:state", state)
    } catch {}
  }

  private hangupSync(): void {
    if (this.starting) {
      this.cancelStart = true
      this.sessionGen++
    }
    const session = this.session
    if (!session) return
    try {
      session.socket.emit("call:leave", {})
    } catch {}
    void session.transport.close()
    this.stopLocalCapture(session)
    for (const key of [...session.remoteAudioEls.keys()]) this.detachRemoteAudioByKey(session, key)
    this.clearTimers(session)
    this.removeSessionListeners(session)
    this.removeSocketHandlers(session)
    void session.wakeLock?.release().catch(() => {})
    this.releaseMediaSession()
    session.releaseLock?.()
    setDictationExternalHold(false)
    try {
      session.socket.disconnect()
    } catch {}
    this.session = null
  }

  private async teardown(): Promise<void> {
    const session = this.session
    if (!session) return
    recordCallLifecycleEvent({ kind: "teardown" })
    this.session = null
    this.clearTimers(session)
    this.removeSocketHandlers(session)
    const closingTransport = session.transport.close().catch(() => {})
    this.stopLocalCapture(session)
    await closingTransport
    for (const key of [...session.remoteAudioEls.keys()]) this.detachRemoteAudioByKey(session, key)
    this.removeSessionListeners(session)
    session.releaseLock?.()
    await session.wakeLock?.release().catch(() => {})
    this.releaseMediaSession()
    try {
      session.socket.disconnect()
    } catch {}
    setDictationExternalHold(false)
    clearCallState()
    setCallConfirmPending(false)
    setCallActiveElsewhere(false)
  }

  private stopLocalCapture(session: CallSession): void {
    session.micTrack?.stop()
    session.cameraTrack?.stop()
    session.micStream?.getTracks().forEach((t) => t.stop())
    void session.audioContext?.close?.().catch(() => {})
    session.micTrack = null
    session.cameraTrack = null
    session.micStream = null
    session.analyser = null
  }

  private removeSocketHandlers(session: CallSession): void {
    for (const { event, handler } of session.socketHandlers.splice(0)) {
      try {
        session.socket.off(event, handler)
      } catch {}
    }
  }

  private removeSessionListeners(session: CallSession): void {
    session.onLifecycle?.()
    if (session.onDeviceChange && typeof navigator !== "undefined" && navigator.mediaDevices) {
      navigator.mediaDevices.removeEventListener("devicechange", session.onDeviceChange)
    }
    session.onLifecycle = null
    session.onDeviceChange = null
  }

  private clearTimers(session: CallSession): void {
    if (session.leaseTimer) clearInterval(session.leaseTimer)
    if (session.watchdogTimer) clearInterval(session.watchdogTimer)
    if (session.pullRetryTimer) clearTimeout(session.pullRetryTimer)
    if (session.transferRetryTimer) clearTimeout(session.transferRetryTimer)
    if (session.meterRaf !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(session.meterRaf)
    session.leaseTimer = null
    session.watchdogTimer = null
    session.pullRetryTimer = null
    session.transferRetryTimer = null
    session.meterRaf = null
  }
}

function resolveCallsUrl(workspaceId: string): string | null {
  const config = getCachedWsConfig(workspaceId)
  if (!config) return null
  const base = import.meta.env.DEV ? config.wsUrl.replace("localhost", window.location.hostname) : config.wsUrl
  const url = new URL(base)
  url.pathname = "/calls"
  return url.toString()
}

function detectSingleActiveCapture(): boolean {
  return isIosWebKit()
}

export function defaultCallManagerDeps(): CallManagerDeps {
  return {
    async startCallRest({
      workspaceId,
      streamId,
      mode,
      mediaIncarnation,
      expectedCallId,
      takeover,
      transferCapability,
    }) {
      return api.post<StartCallResponse>(`/api/workspaces/${workspaceId}/calls`, {
        streamId,
        mode,
        mediaIncarnation,
        expectedCallId,
        takeover,
        transportCapability: "p2p-v1",
        transferCapability,
      })
    },
    async leaveCallRest({ workspaceId, callId }) {
      await api.post(`/api/workspaces/${workspaceId}/calls/${callId}/leave`, {})
    },
    getCallSnapshot({ workspaceId, callId }) {
      return api.get<StartCallResponse>(`/api/workspaces/${workspaceId}/calls/${callId}`)
    },
    requestTransportTransfer({ workspaceId, callId, ...body }) {
      return api.post(`/api/workspaces/${workspaceId}/calls/${callId}/transport-transfers`, body)
    },
    acknowledgeTransferReady({ workspaceId, callId, body }) {
      return api.post(`/api/workspaces/${workspaceId}/calls/${callId}/transport-transfers/ready`, body)
    },
    acknowledgeTransferSwitched({ workspaceId, callId, body }) {
      return api.post(`/api/workspaces/${workspaceId}/calls/${callId}/transport-transfers/switched`, body)
    },
    acknowledgeTransferRestored({ workspaceId, callId, body }) {
      return api.post(`/api/workspaces/${workspaceId}/calls/${callId}/transport-transfers/restored`, body)
    },
    connectSocket(workspaceId) {
      const url = resolveCallsUrl(workspaceId)
      if (!url) return null
      return io(url, { path: "/socket.io/", withCredentials: true, autoConnect: true }) as unknown as CallSocket
    },
    createTransport({ workspaceId, callId, socket, mediaTransport, transportGeneration }) {
      return mediaTransport === "p2p"
        ? new P2pMeshTransport({ workspaceId, callId, socket, generation: transportGeneration })
        : new CloudflareSfuTransport({ workspaceId, callId, generation: transportGeneration })
    },
    acquireUserMedia(constraints) {
      return navigator.mediaDevices.getUserMedia(constraints)
    },
    createAudioContext() {
      const Ctx =
        typeof window !== "undefined"
          ? (window.AudioContext ??
            (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
          : undefined
      return Ctx ? new Ctx() : null
    },
    enumerateDevices() {
      return navigator.mediaDevices.enumerateDevices()
    },
    locks: typeof navigator !== "undefined" && "locks" in navigator ? navigator.locks : null,
    async requestWakeLock() {
      const wl =
        typeof navigator !== "undefined" ? (navigator as Navigator & { wakeLock?: WakeLock }).wakeLock : undefined
      if (!wl) return null
      const sentinel = await wl.request("screen")
      return {
        release: () => sentinel.release(),
        get released() {
          return sentinel.released
        },
      }
    },
    mintIncarnation() {
      return callMediaIncarnationId()
    },
    createMediaSession() {
      return createCallMediaSession()
    },
    singleActiveCapture: detectSingleActiveCapture(),
  }
}

let singleton: CallManager | null = null

export function getCallManager(): CallManager {
  if (!singleton) singleton = new CallManager(defaultCallManagerDeps())
  return singleton
}
