import { describe, expect, it } from "bun:test"
import { socketHandshakeIp } from "./socket-ip"

describe("socketHandshakeIp", () => {
  it("should return the forwarded client ip when the handshake came through the router", () => {
    expect({
      forwarded: socketHandshakeIp({
        headers: { "x-forwarded-for": "198.51.100.7, 10.0.0.2" },
        address: "10.0.0.2",
      }),
      direct: socketHandshakeIp({ headers: {}, address: "203.0.113.4" }),
    }).toEqual({ forwarded: "198.51.100.7", direct: "203.0.113.4" })
  })
})
