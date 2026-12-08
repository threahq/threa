import { describe, expect, it } from "vitest"
import { P2pTrafficCounter } from "./p2p-traffic-counter"

const path = (pairId: string | null, kind: "direct" | "relay" | null) => ({ pairId, kind })

function report(...stats: Array<Record<string, unknown>>): RTCStatsReport {
  return new Map(stats.map((stat) => [String(stat.id), stat])) as unknown as RTCStatsReport
}

function outbound(id: string, bytesSent: number, timestamp: number) {
  return { id, type: "outbound-rtp", bytesSent, timestamp }
}

function inbound(id: string, bytesReceived: number, timestamp: number) {
  return { id, type: "inbound-rtp", bytesReceived, timestamp }
}

describe("P2pTrafficCounter", () => {
  it("should include first observed RTP counters without attributing their history to the current path", () => {
    const counter = new P2pTrafficCounter()

    expect(
      counter.observe(Symbol(), report(outbound("video", 100, 1), inbound("audio", 80, 1)), path("pair", "direct"))
    ).toEqual({
      bytesSent: 100,
      bytesReceived: 80,
      packetsReceived: 0,
      packetsLost: 0,
    })
    expect(counter.totals).toEqual({
      directBytesSent: 0,
      directBytesReceived: 0,
      relayBytesSent: 0,
      relayBytesReceived: 0,
      unknownBytesSent: 100,
      unknownBytesReceived: 80,
    })
  })

  it("should assign stable-path deltas to that path", () => {
    const counter = new P2pTrafficCounter()
    const key = Symbol()
    counter.observe(key, report(outbound("out", 10, 1), inbound("in", 20, 1)), path("pair", "relay"))

    expect(counter.observe(key, report(outbound("out", 15, 2), inbound("in", 27, 2)), path("pair", "relay"))).toEqual({
      bytesSent: 5,
      bytesReceived: 7,
      packetsReceived: 0,
      packetsLost: 0,
    })
    expect(counter.totals).toEqual({
      directBytesSent: 0,
      directBytesReceived: 0,
      relayBytesSent: 5,
      relayBytesReceived: 7,
      unknownBytesSent: 10,
      unknownBytesReceived: 20,
    })
  })

  it.each([
    {
      name: "candidate pair changes while sent bytes advance",
      nextPath: path("other", "direct"),
      nextReport: report(outbound("out", 15, 2), inbound("in", 20, 2)),
      unknownBytesSent: 5,
      unknownBytesReceived: 0,
    },
    {
      name: "path kind changes while received bytes advance",
      nextPath: path("pair", "relay"),
      nextReport: report(outbound("out", 10, 2), inbound("in", 27, 2)),
      unknownBytesSent: 0,
      unknownBytesReceived: 7,
    },
  ])(
    "should assign the interval to unknown when $name",
    ({ nextPath, nextReport, unknownBytesSent, unknownBytesReceived }) => {
      const counter = new P2pTrafficCounter()
      const key = Symbol()
      counter.observe(key, report(outbound("out", 10, 1), inbound("in", 20, 1)), path("pair", "direct"))

      counter.observe(key, nextReport, nextPath)

      expect(counter.totals).toEqual({
        directBytesSent: 0,
        directBytesReceived: 0,
        relayBytesSent: 0,
        relayBytesReceived: 0,
        unknownBytesSent: 10 + unknownBytesSent,
        unknownBytesReceived: 20 + unknownBytesReceived,
      })
    }
  )

  it("should count each RTP counter independently when one resets", () => {
    const counter = new P2pTrafficCounter()
    const key = Symbol()
    counter.observe(key, report(outbound("mic", 100, 1), outbound("video", 1_000, 1)), path("pair", "direct"))

    expect(
      counter.observe(key, report(outbound("mic", 5, 2), outbound("video", 1_100, 2)), path("pair", "direct"))
    ).toEqual({
      bytesSent: 105,
      bytesReceived: 0,
      packetsReceived: 0,
      packetsLost: 0,
    })
  })

  it("should ignore older snapshots instead of treating them as resets", () => {
    const counter = new P2pTrafficCounter()
    const key = Symbol()
    counter.observe(key, report(outbound("out", 100, 20)), path("pair", "direct"))

    expect(counter.observe(key, report(outbound("out", 80, 10)), path("pair", "relay"))).toEqual({
      bytesSent: 0,
      bytesReceived: 0,
      packetsReceived: 0,
      packetsLost: 0,
    })
    expect(counter.observe(key, report(outbound("out", 110, 30)), path("pair", "direct"))).toEqual({
      bytesSent: 10,
      bytesReceived: 0,
      packetsReceived: 0,
      packetsLost: 0,
    })
    expect(counter.totals).toEqual({
      directBytesSent: 10,
      directBytesReceived: 0,
      relayBytesSent: 0,
      relayBytesReceived: 0,
      unknownBytesSent: 100,
      unknownBytesReceived: 0,
    })
  })

  it("should calculate packet loss from reset-safe intervals across RTP identities", () => {
    const counter = new P2pTrafficCounter()
    const key = Symbol()
    const inboundPackets = (id: string, received: number, lost: number, timestamp: number) => ({
      id,
      type: "inbound-rtp",
      bytesReceived: received,
      packetsReceived: received,
      packetsLost: lost,
      timestamp,
    })

    expect(counter.observe(key, report(inboundPackets("video", 1_000, 100, 1)), path("pair", "direct"))).toMatchObject({
      packetsReceived: 0,
      packetsLost: 0,
    })
    expect(counter.observe(key, report(inboundPackets("video", 1_100, 100, 2)), path("pair", "direct"))).toMatchObject({
      packetsReceived: 100,
      packetsLost: 0,
    })
    expect(counter.observe(key, report(inboundPackets("video", 1_110, 110, 3)), path("pair", "direct"))).toMatchObject({
      packetsReceived: 10,
      packetsLost: 10,
    })
    expect(counter.observe(key, report(inboundPackets("video", 5, 2, 4)), path("pair", "direct"))).toMatchObject({
      packetsReceived: 5,
      packetsLost: 2,
    })
  })
})
