import { afterEach, describe, expect, it, vi } from "vitest"
import { P2pMeshTransport } from "./p2p-mesh-transport"

function makeSocket() {
  const handlers = new Map<string, (...args: unknown[]) => void>()
  return {
    emitted: [] as Array<{ event: string; payload: unknown }>,
    emit(event: string, payload: unknown, ack?: (result: unknown) => void) {
      this.emitted.push({ event, payload })
      ack?.({ ok: true })
    },
    on(event: string, handler: (...args: unknown[]) => void) {
      handlers.set(event, handler)
    },
    off(event: string) {
      handlers.delete(event)
    },
    fire(event: string, payload: unknown) {
      handlers.get(event)?.(payload)
    },
    hasHandler(event: string) {
      return handlers.has(event)
    },
  }
}

function makePeerConnection() {
  const transceivers: Array<{
    mid: string | null
    direction: RTCRtpTransceiverDirection
    receiver: { track: { kind: string } }
    stop: ReturnType<typeof vi.fn>
    sender: {
      replaceTrack: ReturnType<typeof vi.fn>
      getParameters: ReturnType<typeof vi.fn>
      setParameters: ReturnType<typeof vi.fn>
    }
  }> = []
  const makeTransceiver = (trackOrKind: MediaStreamTrack | string) => {
    const kind = typeof trackOrKind === "string" ? trackOrKind : trackOrKind.kind
    const transceiver = {
      mid: null as string | null,
      direction: "sendrecv" as RTCRtpTransceiverDirection,
      receiver: { track: { kind } },
      stop: vi.fn(),
      sender: {
        replaceTrack: vi.fn(async () => {}),
        getParameters: vi.fn(() => ({ encodings: [] })),
        setParameters: vi.fn(async () => {}),
      },
    }
    transceivers.push(transceiver)
    return transceiver
  }
  const pc = {
    connectionState: "new",
    signalingState: "stable",
    remoteDescription: null as RTCSessionDescriptionInit | null,
    localDescription: null as RTCSessionDescriptionInit | null,
    ontrack: null as RTCPeerConnection["ontrack"],
    onicecandidate: null as RTCPeerConnection["onicecandidate"],
    onnegotiationneeded: null as RTCPeerConnection["onnegotiationneeded"],
    onconnectionstatechange: null as RTCPeerConnection["onconnectionstatechange"],
    addTransceiver: vi.fn(makeTransceiver),
    getTransceivers: vi.fn(() => transceivers),
    createOffer: vi.fn(async () => ({ type: "offer" as const, sdp: "offer" })),
    createAnswer: vi.fn(async () => ({ type: "answer" as const, sdp: "answer" })),
    setLocalDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      pc.localDescription = description
      pc.signalingState = description.type === "offer" ? "have-local-offer" : "stable"
    }),
    setRemoteDescription: vi.fn(async (description: RTCSessionDescriptionInit) => {
      pc.remoteDescription = description
      pc.signalingState = description.type === "offer" ? "have-remote-offer" : "stable"
      if (description.type === "offer" && !transceivers.some(({ mid }) => mid !== null)) {
        makeTransceiver("audio").mid = "0"
        makeTransceiver("video").mid = "1"
      }
    }),
    addIceCandidate: vi.fn(async () => {}),
    restartIce: vi.fn(),
    getConfiguration: vi.fn(() => ({ iceServers: [] })),
    setConfiguration: vi.fn(),
    getStats: vi.fn(async () => new Map()),
    close: vi.fn(),
  }
  return pc
}

const credentials = {
  iceServers: [{ urls: "turn:example.test:3478", username: "u", credential: "c" }],
  expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
}

async function setup(ids: { local: string; peer: string } = { local: "ep_a", peer: "ep_b" }) {
  const socket = makeSocket()
  const pc = makePeerConnection()
  const transport = new P2pMeshTransport({
    workspaceId: "ws_1",
    callId: "call_1",
    socket,
    generation: 4,
    createPeerConnection: () => pc as unknown as RTCPeerConnection,
    fetchCredentials: vi.fn(async () => credentials),
  })
  await transport.connect({ endpointId: ids.local, mediaIncarnation: "inc_a" })
  await transport.syncPeers(
    [
      {
        endpointId: ids.peer,
        epoch: 2,
        mediaIncarnation: "inc_b",
        publications: [
          { ref: { endpointId: ids.peer, kind: "mic", publicationId: "pub_mic" } },
          { ref: { endpointId: ids.peer, kind: "camera", publicationId: "pub_camera" } },
        ],
      },
    ],
    4
  )
  return { socket, pc, transport }
}

describe("P2pMeshTransport", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("should buffer candidates by negotiation identity and discard delayed generations", async () => {
    const { socket, pc, transport } = await setup()
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "old",
      kind: "candidate",
      candidate: { candidate: "old-candidate" },
    })
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "current",
      kind: "candidate",
      candidate: { candidate: "current-candidate" },
    })
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "current",
      kind: "description",
      description: { type: "offer", sdp: "offer" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pc.addIceCandidate).toHaveBeenCalledTimes(1)
    expect(pc.addIceCandidate).toHaveBeenCalledWith({ candidate: "current-candidate" })
    await transport.close()
  })

  it("should contain rejected ICE candidates without failing the transport", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {})
    const { socket, pc, transport } = await setup()
    pc.addIceCandidate.mockRejectedValue(new DOMException("stale candidate", "OperationError"))
    const signal = {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "current",
    }
    socket.fire("call:p2p:signal", {
      ...signal,
      kind: "candidate",
      candidate: { candidate: "buffered-candidate" },
    })
    socket.fire("call:p2p:signal", {
      ...signal,
      kind: "description",
      description: { type: "offer", sdp: "offer" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    socket.fire("call:p2p:signal", {
      ...signal,
      kind: "candidate",
      candidate: { candidate: "direct-candidate" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect({ state: transport.connectionState, warnings: warning.mock.calls }).toEqual({
      state: "connected",
      warnings: [
        [
          "P2P ICE candidate rejected",
          expect.objectContaining({
            endpointId: "ep_b",
            negotiationId: "current",
            error: expect.objectContaining({ name: "OperationError", message: "stale candidate" }),
          }),
        ],
        [
          "P2P ICE candidate rejected",
          expect.objectContaining({
            endpointId: "ep_b",
            negotiationId: "current",
            error: expect.objectContaining({ name: "OperationError", message: "stale candidate" }),
          }),
        ],
      ],
    })
    await transport.close()
  })

  it("should replay an offer that arrives before a simultaneous peer roster update", async () => {
    const socket = makeSocket()
    const pc = makePeerConnection()
    const transport = new P2pMeshTransport({
      workspaceId: "ws_1",
      callId: "call_1",
      socket,
      generation: 4,
      createPeerConnection: () => pc as unknown as RTCPeerConnection,
      fetchCredentials: vi.fn(async () => credentials),
    })
    await transport.connect({ endpointId: "ep_a", mediaIncarnation: "inc_a" })
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "early",
      kind: "description",
      description: { type: "offer", sdp: "offer" },
    })
    await transport.syncPeers([{ endpointId: "ep_b", epoch: 2, mediaIncarnation: "inc_b", publications: [] }], 4)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: "offer", sdp: "offer" })
    await transport.close()
  })

  it("should not replace a roster-authorized peer with a delayed incarnation signal", async () => {
    const { socket, pc, transport } = await setup()
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_old",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "delayed",
      kind: "description",
      description: { type: "offer", sdp: "old-offer" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect({ closes: pc.close.mock.calls, remoteDescriptions: pc.setRemoteDescription.mock.calls }).toEqual({
      closes: [],
      remoteDescriptions: [],
    })
    await transport.close()
  })

  it("should let the impolite peer own the initial offer and reuse its camera sender", async () => {
    vi.useFakeTimers()
    const { socket, pc, transport } = await setup()
    const first = { kind: "video", id: "first" } as MediaStreamTrack
    const second = { kind: "video", id: "second" } as MediaStreamTrack

    expect(pc.addTransceiver.mock.calls).toEqual([
      ["audio", { direction: "sendrecv", sendEncodings: [{}] }],
      ["video", { direction: "sendrecv", sendEncodings: [{}] }],
    ])
    await vi.advanceTimersByTimeAsync(50)
    expect(socket.emitted).toContainEqual({
      event: "call:p2p:signal",
      payload: expect.objectContaining({ kind: "description", description: { type: "offer", sdp: "offer" } }),
    })

    await transport.publish("camera", first)
    await transport.unpublish("camera")
    await transport.publish("camera", second)

    expect(pc.addTransceiver).toHaveBeenCalledTimes(2)
    const sender = pc.addTransceiver.mock.results[1].value.sender
    expect(sender.replaceTrack.mock.calls.map((call: [MediaStreamTrack | null]) => call[0])).toEqual([
      first,
      null,
      second,
    ])
    await transport.close()
  })

  it("should roll back a polite colliding offer and answer it", async () => {
    const { socket, pc, transport } = await setup({ local: "ep_z", peer: "ep_a" })
    pc.signalingState = "have-local-offer"
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_z",
      recipientEpoch: 1,
      senderEndpointId: "ep_a",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "remote-offer",
      kind: "description",
      description: { type: "offer", sdp: "offer" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(pc.setLocalDescription.mock.calls.map(([description]) => description.type)).toContain("rollback")
    expect(socket.emitted).toContainEqual({
      event: "call:p2p:signal",
      payload: expect.objectContaining({
        kind: "description",
        negotiationId: "remote-offer",
        description: { type: "answer", sdp: "answer" },
      }),
    })
    await transport.close()
  })

  it("should ignore an answer to an older local negotiation", async () => {
    const { socket, pc, transport } = await setup()
    await transport.reconnect()
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_a",
      recipientEpoch: 1,
      senderEndpointId: "ep_b",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "old-offer",
      kind: "description",
      description: { type: "answer", sdp: "stale-answer" },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pc.setRemoteDescription).not.toHaveBeenCalled()
    await transport.close()
  })

  it("should restart ICE and send a fresh offer after signaling reconnects", async () => {
    const { socket, pc, transport } = await setup()
    await transport.reconnect()

    expect(pc.restartIce).toHaveBeenCalledTimes(1)
    expect(socket.emitted).toContainEqual({
      event: "call:p2p:signal",
      payload: expect.objectContaining({ kind: "description", description: { type: "offer", sdp: "offer" } }),
    })
    await transport.close()
  })

  it("should reject initial connection when TURN credentials are unavailable", async () => {
    const socket = makeSocket()
    const transport = new P2pMeshTransport({
      workspaceId: "ws_1",
      callId: "call_1",
      socket,
      generation: 4,
      fetchCredentials: vi.fn(async () => {
        throw new Error("unavailable")
      }),
    })

    await expect(transport.connect({ endpointId: "ep_a", mediaIncarnation: "inc_a" })).rejects.toThrow("unavailable")
    expect({ state: transport.connectionState, signalHandler: socket.hasHandler("call:p2p:signal") }).toEqual({
      state: "failed",
      signalHandler: false,
    })
    await transport.close()
  })

  it("should preserve signaling received while TURN credentials are pending", async () => {
    const socket = makeSocket()
    const pc = makePeerConnection()
    let resolveCredentials!: (value: typeof credentials) => void
    const transport = new P2pMeshTransport({
      workspaceId: "ws_1",
      callId: "call_1",
      socket,
      generation: 4,
      createPeerConnection: () => pc as unknown as RTCPeerConnection,
      fetchCredentials: () =>
        new Promise((resolve) => {
          resolveCredentials = resolve
        }),
    })
    const connecting = transport.connect({ endpointId: "ep_z", mediaIncarnation: "inc_a" })
    socket.fire("call:p2p:signal", {
      callId: "call_1",
      recipientEndpointId: "ep_z",
      recipientEpoch: 1,
      senderEndpointId: "ep_a",
      senderEpoch: 2,
      senderMediaIncarnation: "inc_b",
      recipientMediaIncarnation: "inc_a",
      generation: 4,
      negotiationId: "early",
      kind: "description",
      description: { type: "offer", sdp: "early-offer" },
    })
    resolveCredentials(credentials)
    await connecting
    await transport.syncPeers([{ endpointId: "ep_a", epoch: 2, mediaIncarnation: "inc_b", publications: [] }], 4)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pc.setRemoteDescription).toHaveBeenCalledWith({ type: "offer", sdp: "early-offer" })
    await transport.close()
  })

  it("should cap only the selected peer while preserving the aggregate camera budget", async () => {
    const socket = makeSocket()
    const pcs: ReturnType<typeof makePeerConnection>[] = []
    const transport = new P2pMeshTransport({
      workspaceId: "ws_1",
      callId: "call_1",
      socket,
      generation: 4,
      createPeerConnection: () => {
        const pc = makePeerConnection()
        pcs.push(pc)
        return pc as unknown as RTCPeerConnection
      },
      fetchCredentials: vi.fn(async () => credentials),
    })
    await transport.connect({ endpointId: "ep_0", mediaIncarnation: "inc_local" })
    const peers = ["ep_slow", "ep_healthy"].map((endpointId) => ({
      endpointId,
      epoch: 1,
      mediaIncarnation: `inc_${endpointId}`,
      publications: [],
    }))
    await transport.syncPeers(peers, 4)
    await transport.publish("camera", { kind: "video" } as MediaStreamTrack)
    await transport.setPublishEncoding("camera", { maxBitrate: 1_500_000 })
    await transport.setPeerPublishEncoding("ep_slow", "camera", { maxBitrate: 350_000 })

    const slowSender = pcs[0].addTransceiver.mock.results[1].value.sender
    const healthySender = pcs[1].addTransceiver.mock.results[1].value.sender
    expect(slowSender.setParameters).toHaveBeenLastCalledWith({ encodings: [{ maxBitrate: 350_000 }] })
    expect(healthySender.setParameters).toHaveBeenLastCalledWith({ encodings: [{ maxBitrate: 750_000 }] })

    await transport.setPeerPublishEncoding("ep_slow", "camera", { maxBitrate: 1_500_000 })
    expect(slowSender.setParameters).toHaveBeenLastCalledWith({ encodings: [{ maxBitrate: 750_000 }] })

    await transport.syncPeers(
      [...peers, { endpointId: "ep_new", epoch: 1, mediaIncarnation: "inc_new", publications: [] }],
      4
    )
    const newSender = pcs[2].addTransceiver.mock.results[1].value.sender
    for (const sender of [slowSender, healthySender, newSender]) {
      expect(sender.setParameters).toHaveBeenLastCalledWith({ encodings: [{ maxBitrate: 500_000 }] })
    }
    await transport.close()
  })

  it("should await a final traffic sample before closing a removed peer", async () => {
    const { pc, transport } = await setup()
    let resolveStats!: (report: Map<string, unknown>) => void
    pc.getStats.mockImplementationOnce(() => new Promise((resolve) => (resolveStats = resolve)))

    await transport.syncPeers([], 4)
    expect(pc.close).not.toHaveBeenCalled()

    resolveStats(new Map())
    await vi.waitFor(() => expect(pc.close).toHaveBeenCalledTimes(1))
    await transport.close()
  })

  it("should report per-peer interval traffic and preserve direct and relay totals across replacement", async () => {
    const socket = makeSocket()
    const pcs: ReturnType<typeof makePeerConnection>[] = []
    const transport = new P2pMeshTransport({
      workspaceId: "ws_1",
      callId: "call_1",
      socket,
      generation: 4,
      createPeerConnection: () => {
        const pc = makePeerConnection()
        pcs.push(pc)
        return pc as unknown as RTCPeerConnection
      },
      fetchCredentials: vi.fn(async () => credentials),
    })
    await transport.connect({ endpointId: "ep_local", mediaIncarnation: "inc_local" })
    const descriptor = (endpointId: string, mediaIncarnation: string) => ({
      endpointId,
      epoch: 1,
      mediaIncarnation,
      publications: [],
    })
    await transport.syncPeers([descriptor("ep_direct", "inc_d"), descriptor("ep_relay", "inc_r")], 4)
    const stats = (sent: number, received: number, remoteType: "host" | "relay") =>
      new Map([
        ["transport", { id: "transport", type: "transport", selectedCandidatePairId: "pair" }],
        [
          "pair",
          {
            id: "pair",
            type: "candidate-pair",
            state: "succeeded",
            localCandidateId: "local",
            remoteCandidateId: "remote",
            currentRoundTripTime: 0.02,
          },
        ],
        ["local", { id: "local", type: "local-candidate", candidateType: "host" }],
        ["remote", { id: "remote", type: "remote-candidate", candidateType: remoteType }],
        [
          "out",
          {
            id: "out",
            type: "outbound-rtp",
            kind: "video",
            bytesSent: sent,
            packetsSent: 10,
            qualityLimitationReason: "none",
            totalEncodeTime: 0.1,
            framesEncoded: 10,
          },
        ],
        [
          "in",
          { id: "in", type: "inbound-rtp", kind: "video", bytesReceived: received, packetsReceived: 9, packetsLost: 1 },
        ],
      ])
    pcs[0].getStats.mockResolvedValue(stats(100, 80, "host"))
    pcs[1].getStats.mockResolvedValue(stats(200, 160, "relay"))
    const first = await transport.getStats()
    expect(first).toMatchObject({
      bytesSent: 300,
      bytesReceived: 240,
      directBytesSent: 0,
      directBytesReceived: 0,
      relayBytesSent: 0,
      relayBytesReceived: 0,
      unknownBytesSent: 300,
      unknownBytesReceived: 240,
      packetLoss: null,
      qualityLimitation: "none",
      peers: [
        { endpointId: "ep_direct", candidateType: "host", intervalBytesSent: 100, intervalBytesReceived: 80 },
        { endpointId: "ep_relay", candidateType: "relay", intervalBytesSent: 200, intervalBytesReceived: 160 },
      ],
    })
    pcs[0].getStats.mockResolvedValue(stats(140, 100, "host"))
    pcs[1].getStats.mockResolvedValue(stats(230, 200, "relay"))
    expect(await transport.getStats()).toMatchObject({
      bytesSent: 70,
      bytesReceived: 60,
      directBytesSent: 40,
      relayBytesSent: 30,
    })

    pcs[0].getStats.mockResolvedValue(stats(5, 4, "host"))
    expect(await transport.getStats()).toMatchObject({
      bytesSent: 5,
      bytesReceived: 4,
      directBytesSent: 45,
      directBytesReceived: 24,
    })

    await transport.syncPeers([descriptor("ep_direct", "inc_d_2"), descriptor("ep_relay", "inc_r")], 4)
    pcs[2].getStats.mockResolvedValue(stats(15, 10, "host"))
    expect(await transport.getStats()).toMatchObject({
      bytesSent: 15,
      directBytesSent: 45,
      relayBytesSent: 30,
      unknownBytesSent: 315,
      unknownBytesReceived: 250,
    })
    pcs[2].getStats.mockResolvedValue(stats(25, 20, "host"))
    await transport.close()
    expect(await transport.getStats()).toMatchObject({
      directBytesSent: 55,
      directBytesReceived: 34,
      relayBytesSent: 30,
      unknownBytesSent: 315,
    })
  })
})
