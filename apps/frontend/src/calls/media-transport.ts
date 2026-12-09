import { summarizeSdpMSections } from "@threahq/types"
import { api } from "@/api/client"
import type { PublishedTrackKind } from "./config"

export interface SessionDescriptor {
  endpointId: string
  mediaIncarnation: string
  generation?: number
  sessionId?: string | null
}

export interface PeerTrackRef {
  endpointId: string
  kind: PublishedTrackKind
  publicationId: string
}

export interface PeerDescriptor {
  endpointId: string
  epoch: number
  mediaIncarnation: string | null
  publications: Array<{
    ref: PeerTrackRef
    providerLocator?: { sessionId: string; trackName: string }
  }>
}

export interface RemoteTrackEvent {
  ref: PeerTrackRef
  track: MediaStreamTrack
}

export type TransportConnectionState = "new" | "connecting" | "connected" | "reconnecting" | "closed" | "failed"

export interface PeerTransportStats {
  endpointId: string
  candidateType: RTCIceCandidateType | null
  rttMs: number | null
  packetLoss: number | null
  qualityLimitation: "none" | "cpu" | "bandwidth" | "other" | null
  encodeTimeMs: number | null
  intervalBytesSent: number
  intervalBytesReceived: number
}

export interface TransportStats {
  rttMs: number | null
  packetLoss: number | null
  qualityLimitation: "none" | "cpu" | "bandwidth" | "other" | null
  encodeTimeMs: number | null
  candidateType?: RTCIceCandidateType | null
  bytesSent?: number
  bytesReceived?: number
  peers?: PeerTransportStats[]
  directBytesSent?: number
  directBytesReceived?: number
  relayBytesSent?: number
  relayBytesReceived?: number
  unknownBytesSent?: number
  unknownBytesReceived?: number
}

export interface MediaTransport {
  connect(descriptor: SessionDescriptor): Promise<void>
  publish(kind: PublishedTrackKind, track: MediaStreamTrack): Promise<void>
  unpublish(kind: PublishedTrackKind, opts?: { reason?: string }): Promise<void>
  setPublishEncoding(kind: PublishedTrackKind, params: { maxBitrate?: number }): Promise<void>
  setPeerPublishEncoding?(endpointId: string, kind: PublishedTrackKind, params: { maxBitrate?: number }): Promise<void>
  pull(ref: PeerTrackRef): Promise<void>
  stopPull(ref: PeerTrackRef): Promise<void>
  syncPeers(peers: PeerDescriptor[], generation: number): Promise<void>
  reconnect?(): Promise<void>
  hasInboundByteProgress?(ref: PeerTrackRef): Promise<boolean>
  hasEstablishedOwnPublications?(): boolean
  getStats(): Promise<TransportStats>
  close(): Promise<void>
  readonly connectionState: TransportConnectionState
  onRemoteTrack: ((event: RemoteTrackEvent) => void) | null
  onRemoteTrackEnded: ((ref: PeerTrackRef) => void) | null
  onConnectionStateChange: ((state: TransportConnectionState) => void) | null
}

interface CfSessionDescription {
  type: "offer" | "answer"
  sdp: string
}

interface CfTrackResult {
  mid?: string
  trackName?: string
  errorCode?: string
  errorDescription?: string
}

interface CfCreateSessionResult {
  cfSessionId: string
  sessionDescription?: CfSessionDescription
  idempotent: boolean
}

interface CfTracksResult {
  requiresImmediateRenegotiation: boolean
  tracks: CfTrackResult[]
  sessionDescription?: CfSessionDescription
  rosterVersion?: number
}

interface CfRenegotiateResult {
  sessionDescription?: CfSessionDescription
}

interface CfCloseTracksResult {
  tracks?: CfTrackResult[]
  sessionDescription?: CfSessionDescription
}

type PostJson = <T>(path: string, body: unknown) => Promise<T>

export interface CallProxyClient {
  createSession(): Promise<CfCreateSessionResult>
  publishTracks(args: {
    sdp: CfSessionDescription
    tracks: Array<{ kind: PublishedTrackKind; mid: string; trackName: string }>
  }): Promise<CfTracksResult>
  pullTracks(tracks: Array<{ sessionId: string; trackName: string }>): Promise<CfTracksResult>
  renegotiate(sdp: CfSessionDescription): Promise<CfRenegotiateResult>
  closeTracks(args: {
    mids: string[]
    unpublishKinds?: PublishedTrackKind[]
    sdp?: CfSessionDescription
    reason?: string
  }): Promise<CfCloseTracksResult>
}

export function createCallProxyClient(args: {
  workspaceId: string
  callId: string
  endpointId: string
  mediaIncarnation: string
  generation?: number
  sessionId?: string | null
  post?: PostJson
}): CallProxyClient {
  const { workspaceId, callId, endpointId, mediaIncarnation, generation, sessionId } = args
  const post: PostJson = args.post ?? ((path, body) => api.post(path, body))
  const base = `/api/workspaces/${workspaceId}/calls/${callId}/endpoints/${endpointId}/cf`
  return {
    createSession: () => post(`${base}/session`, { mediaIncarnation, generation, sessionId }),
    publishTracks: ({ sdp, tracks }) =>
      post(`${base}/tracks/publish`, { mediaIncarnation, generation, sessionId, sdp, tracks }),
    pullTracks: (tracks) => post(`${base}/tracks/pull`, { mediaIncarnation, generation, sessionId, tracks }),
    renegotiate: (sdp) => post(`${base}/renegotiate`, { mediaIncarnation, generation, sessionId, sdp }),
    closeTracks: ({ mids, unpublishKinds, sdp, reason }) =>
      post(`${base}/tracks/close`, { mediaIncarnation, generation, sessionId, mids, unpublishKinds, sdp, reason }),
  }
}

interface CloudflareSfuTransportDeps {
  workspaceId: string
  callId: string
  generation?: number
  sessionId?: string | null
  post?: PostJson
  createPeerConnection?: () => RTCPeerConnection
}

function describeNegotiationFailure(
  operation: string,
  err: unknown,
  offerSdp: string | undefined,
  answerSdp: string | undefined
): Error {
  const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err)
  const wrapped = new Error(
    `${operation} failed — ${detail} (offer: ${summarizeSdpMSections(offerSdp)}; answer: ${summarizeSdpMSections(answerSdp)})`,
    { cause: err }
  )
  wrapped.name = "TransportNegotiationError"
  return wrapped
}

function pickWorst(reasons: Array<string | undefined>): TransportStats["qualityLimitation"] {
  if (reasons.includes("bandwidth")) return "bandwidth"
  if (reasons.includes("cpu")) return "cpu"
  if (reasons.some((r) => r && r !== "none")) return "other"
  if (reasons.some((r) => r === "none")) return "none"
  return null
}

export class CloudflareSfuTransport implements MediaTransport {
  private readonly workspaceId: string
  private readonly callId: string
  private readonly generation?: number
  private readonly sessionId?: string | null
  private readonly post?: PostJson
  private readonly pcFactory: () => RTCPeerConnection

  private pc: RTCPeerConnection | null = null
  private proxy: CallProxyClient | null = null
  private descriptor: SessionDescriptor | null = null

  private readonly publishTransceivers = new Map<PublishedTrackKind, RTCRtpTransceiver>()
  private readonly publishEncodingSettings = new Map<PublishedTrackKind, { maxBitrate?: number }>()
  private readonly pullByMid = new Map<string, PeerTrackRef>()
  private readonly pulledRefs = new Map<string, PeerTrackRef>()
  private readonly remoteTracks = new Map<string, MediaStreamTrack>()
  private readonly providerLocators = new Map<string, { sessionId: string; trackName: string }>()
  private readonly inboundByteSamples = new Map<string, number>()

  private queue: Promise<unknown> = Promise.resolve()
  private _state: TransportConnectionState = "new"
  private closed = false

  onRemoteTrack: ((event: RemoteTrackEvent) => void) | null = null
  onRemoteTrackEnded: ((ref: PeerTrackRef) => void) | null = null
  onConnectionStateChange: ((state: TransportConnectionState) => void) | null = null

  constructor(deps: CloudflareSfuTransportDeps) {
    this.workspaceId = deps.workspaceId
    this.callId = deps.callId
    this.generation = deps.generation
    this.sessionId = deps.sessionId
    this.post = deps.post
    this.pcFactory = deps.createPeerConnection ?? (() => new RTCPeerConnection())
  }

  get connectionState(): TransportConnectionState {
    return this._state
  }

  private setState(state: TransportConnectionState): void {
    if (this._state === state) return
    this._state = state
    this.onConnectionStateChange?.(state)
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(() => job())
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async connect(descriptor: SessionDescriptor): Promise<void> {
    if (this.pc) throw new Error("Transport already connected")
    this.descriptor = descriptor
    this.proxy = createCallProxyClient({
      workspaceId: this.workspaceId,
      callId: this.callId,
      endpointId: descriptor.endpointId,
      mediaIncarnation: descriptor.mediaIncarnation,
      generation: descriptor.generation ?? this.generation,
      sessionId: descriptor.sessionId ?? this.sessionId,
      post: this.post,
    })
    const pc = this.pcFactory()
    this.pc = pc
    this.setState("connecting")

    pc.ontrack = (event: RTCTrackEvent) => {
      const mid = event.transceiver?.mid ?? null
      const ref = mid ? this.pullByMid.get(mid) : undefined
      if (!ref) return
      const key = peerTrackRefKey(ref)
      this.remoteTracks.set(key, event.track)
      this.onRemoteTrack?.({ ref, track: event.track })
      event.track.addEventListener(
        "ended",
        () => {
          if (this.remoteTracks.get(key) !== event.track) return
          this.remoteTracks.delete(key)
          this.onRemoteTrackEnded?.(ref)
        },
        { once: true }
      )
    }
    pc.onconnectionstatechange = () => {
      if (this.closed) return
      switch (pc.connectionState) {
        case "connected":
          this.setState("connected")
          break
        case "disconnected":
          this.setState("reconnecting")
          break
        case "failed":
          this.setState("failed")
          break
        case "closed":
          this.setState("closed")
          break
      }
    }

    await this.enqueue(async () => {
      const created = await this.proxy!.createSession()
      if (created.sessionDescription?.type === "offer") {
        await pc.setRemoteDescription(created.sessionDescription)
        const answer = await pc.createAnswer()
        await pc.setLocalDescription(answer)
        await this.proxy!.renegotiate({ type: "answer", sdp: answer.sdp ?? "" })
      }
    })
  }

  async syncPeers(peers: PeerDescriptor[], _generation: number): Promise<void> {
    this.providerLocators.clear()
    for (const peer of peers) {
      for (const publication of peer.publications) {
        if (publication.providerLocator)
          this.providerLocators.set(peerTrackRefKey(publication.ref), publication.providerLocator)
      }
    }
  }

  async publish(kind: PublishedTrackKind, track: MediaStreamTrack): Promise<void> {
    await this.enqueue(async () => {
      const pc = this.requirePc()
      const trackName = this.trackName(kind)
      let transceiver = this.publishTransceivers.get(kind)
      if (transceiver) {
        await transceiver.sender.replaceTrack(track)
        await this.applyPublishEncoding(transceiver.sender, this.publishEncodingSettings.get(kind))
        return
      }
      transceiver = pc.addTransceiver(track, { direction: "sendonly" })
      this.publishTransceivers.set(kind, transceiver)
      await this.applyPublishEncoding(transceiver.sender, this.publishEncodingSettings.get(kind))
      let offerSdp = ""
      let answerSdp: string | undefined
      try {
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        offerSdp = offer.sdp ?? ""
        const result = await this.proxy!.publishTracks({
          sdp: { type: "offer", sdp: offerSdp },
          tracks: [{ kind, mid: transceiver.mid ?? "", trackName }],
        })
        answerSdp = result.sessionDescription?.sdp
        await this.applyAnswerAndMaybeRenegotiate(result)
      } catch (err) {
        this.publishTransceivers.delete(kind)
        await this.rollbackToStable(pc)
        try {
          transceiver.stop()
        } catch {}
        throw describeNegotiationFailure(`publish ${kind}`, err, offerSdp, answerSdp)
      }
    })
  }

  async setPublishEncoding(kind: PublishedTrackKind, params: { maxBitrate?: number }): Promise<void> {
    this.publishEncodingSettings.set(kind, params)
    const transceiver = this.publishTransceivers.get(kind)
    if (transceiver) await this.applyPublishEncoding(transceiver.sender, params)
  }

  private async applyPublishEncoding(sender: RTCRtpSender, params: { maxBitrate?: number } | undefined): Promise<void> {
    if (!params) return
    const current = sender.getParameters()
    if (!current.encodings || current.encodings.length === 0) current.encodings = [{}]
    const perEncoding =
      params.maxBitrate == null ? undefined : Math.floor(params.maxBitrate / Math.max(1, current.encodings.length))
    for (const enc of current.encodings) enc.maxBitrate = perEncoding
    try {
      await sender.setParameters(current)
    } catch {}
  }

  async unpublish(kind: PublishedTrackKind, opts?: { reason?: string }): Promise<void> {
    await this.enqueue(async () => {
      const transceiver = this.publishTransceivers.get(kind)
      this.publishTransceivers.delete(kind)
      const mid = transceiver?.mid ?? null
      if (transceiver) {
        try {
          await transceiver.sender.replaceTrack(null)
        } catch {}
        try {
          transceiver.stop()
        } catch {}
      }
      const pc = this.requirePc()
      let sdp: CfSessionDescription | undefined
      if (mid) {
        try {
          const offer = await pc.createOffer()
          await pc.setLocalDescription(offer)
          sdp = { type: "offer", sdp: offer.sdp ?? "" }
        } catch {}
      }
      let result: CfCloseTracksResult
      try {
        result = await this.proxy!.closeTracks({
          mids: mid ? [mid] : [],
          unpublishKinds: [kind],
          sdp,
          reason: opts?.reason?.slice(0, 2048),
        })
      } catch (err) {
        if (sdp) await this.rollbackToStable(pc)
        throw err
      }
      if (sdp && result.sessionDescription?.type === "answer") {
        try {
          await pc.setRemoteDescription(result.sessionDescription)
        } catch (err) {
          await this.rollbackToStable(pc)
          throw err
        }
      } else if (sdp) {
        await this.rollbackToStable(pc)
      }
    })
  }

  async pull(ref: PeerTrackRef): Promise<void> {
    await this.enqueue(async () => {
      const pc = this.requirePc()
      let cfOfferSdp: string | undefined
      const allocatedMids: string[] = []
      try {
        const locator = this.providerLocators.get(peerTrackRefKey(ref))
        if (!locator) throw new Error("Peer publication has no SFU locator")
        const result = await this.proxy!.pullTracks([locator])
        cfOfferSdp = result.sessionDescription?.sdp
        for (const t of result.tracks) {
          if (t.mid) {
            allocatedMids.push(t.mid)
            this.pullByMid.set(t.mid, ref)
          }
        }
        this.pulledRefs.set(peerTrackRefKey(ref), ref)
        if (result.sessionDescription?.type === "offer") {
          await pc.setRemoteDescription(result.sessionDescription)
          const answer = await pc.createAnswer()
          await pc.setLocalDescription(answer)
          await this.proxy!.renegotiate({ type: "answer", sdp: answer.sdp ?? "" })
        } else if (result.requiresImmediateRenegotiation) {
          await this.renegotiateFromRemote()
        }
      } catch (err) {
        const key = peerTrackRefKey(ref)
        this.pulledRefs.delete(key)
        for (const [mid, r] of this.pullByMid) {
          if (peerTrackRefKey(r) === key) this.pullByMid.delete(mid)
        }
        await this.rollbackToStable(pc)
        if (allocatedMids.length > 0) {
          try {
            await this.proxy!.closeTracks({ mids: allocatedMids })
          } catch {}
        }
        throw describeNegotiationFailure(`pull ${ref.kind}`, err, cfOfferSdp, undefined)
      }
    })
  }

  async stopPull(ref: PeerTrackRef): Promise<void> {
    await this.enqueue(async () => {
      const key = peerTrackRefKey(ref)
      if (!this.pulledRefs.has(key)) return
      this.pulledRefs.delete(key)
      this.remoteTracks.delete(key)
      const mids: string[] = []
      for (const [mid, r] of this.pullByMid) {
        if (peerTrackRefKey(r) === key) mids.push(mid)
      }
      for (const mid of mids) this.pullByMid.delete(mid)
      if (mids.length === 0) return
      await this.proxy!.closeTracks({ mids })
    })
  }

  async hasInboundByteProgress(ref: PeerTrackRef): Promise<boolean> {
    const pc = this.pc
    const key = peerTrackRefKey(ref)
    const track = this.remoteTracks.get(key)
    if (!pc || !track) return false
    const report = await pc.getStats()
    let bytes: number | null = null
    report.forEach((value) => {
      const stat = value as Record<string, unknown> & { type: string }
      if (stat.type === "inbound-rtp" && stat.trackIdentifier === track.id && typeof stat.bytesReceived === "number")
        bytes = Math.max(bytes ?? 0, stat.bytesReceived)
    })
    if (bytes === null) return false
    const previous = this.inboundByteSamples.get(key)
    this.inboundByteSamples.set(key, bytes)
    return previous !== undefined && bytes > previous
  }

  hasEstablishedOwnPublications(): boolean {
    return this._state === "connected" && this.publishTransceivers.size > 0
  }

  async getStats(): Promise<TransportStats> {
    const pc = this.pc
    if (!pc) return { rttMs: null, packetLoss: null, qualityLimitation: null, encodeTimeMs: null }
    const report = await pc.getStats()
    let rttMs: number | null = null
    let packetLoss: number | null = null
    let encodeTimeMs: number | null = null
    const qualityReasons: Array<string | undefined> = []
    let received = 0
    let lost = 0
    report.forEach((s) => {
      const stat = s as Record<string, unknown> & { type: string }
      if (stat.type === "candidate-pair" && stat.nominated && typeof stat.currentRoundTripTime === "number") {
        rttMs = stat.currentRoundTripTime * 1000
      }
      if (stat.type === "outbound-rtp" && (stat.kind === "video" || stat.mediaType === "video")) {
        qualityReasons.push(stat.qualityLimitationReason as string | undefined)
        if (
          typeof stat.totalEncodeTime === "number" &&
          typeof stat.framesEncoded === "number" &&
          stat.framesEncoded > 0
        ) {
          encodeTimeMs = (stat.totalEncodeTime / stat.framesEncoded) * 1000
        }
      }
      if (stat.type === "inbound-rtp") {
        if (typeof stat.packetsReceived === "number") received += stat.packetsReceived
        if (typeof stat.packetsLost === "number") lost += stat.packetsLost
      }
    })
    if (received + lost > 0) packetLoss = lost / (received + lost)
    return { rttMs, packetLoss, qualityLimitation: pickWorst(qualityReasons), encodeTimeMs }
  }

  async close(): Promise<void> {
    this.closed = true
    this.setState("closed")
    const pc = this.pc
    this.pc = null
    if (pc) {
      pc.ontrack = null
      pc.onconnectionstatechange = null
      try {
        pc.close()
      } catch {}
    }
    this.publishTransceivers.clear()
    this.pullByMid.clear()
    this.pulledRefs.clear()
    this.remoteTracks.clear()
    this.providerLocators.clear()
    this.inboundByteSamples.clear()
  }

  private async applyAnswerAndMaybeRenegotiate(result: CfTracksResult): Promise<void> {
    const pc = this.requirePc()
    if (result.sessionDescription?.type === "answer") {
      await pc.setRemoteDescription(result.sessionDescription)
    }
    if (result.requiresImmediateRenegotiation) {
      await this.renegotiateFromRemote()
    }
  }

  private async renegotiateFromRemote(): Promise<void> {
    const pc = this.requirePc()
    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    const result = await this.proxy!.renegotiate({ type: "offer", sdp: offer.sdp ?? "" })
    if (result.sessionDescription?.type === "answer") {
      await pc.setRemoteDescription(result.sessionDescription)
    }
  }

  private async rollbackToStable(pc: RTCPeerConnection): Promise<void> {
    try {
      if (pc.signalingState === "have-local-offer") {
        await pc.setLocalDescription({ type: "rollback" })
      } else if (pc.signalingState === "have-remote-offer") {
        await pc.setRemoteDescription({ type: "rollback" })
      }
    } catch {}
  }

  private requirePc(): RTCPeerConnection {
    if (!this.pc) throw new Error("Transport is not connected")
    return this.pc
  }

  private trackName(kind: PublishedTrackKind): string {
    return `${this.descriptor!.endpointId}:${kind}`
  }
}

export function peerTrackRefKey(ref: PeerTrackRef): string {
  return JSON.stringify([ref.endpointId, ref.kind, ref.publicationId])
}
