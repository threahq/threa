import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { getCachedWsConfig, setCachedWsConfig } from "./cached-ws-config"

describe("cached-ws-config", () => {
  beforeEach(() => localStorage.clear())
  afterEach(() => localStorage.clear())

  it("round-trips per-workspace socket config", () => {
    setCachedWsConfig("ws_1", { region: "us-east", wsUrl: "wss://edge.example/ws" })
    expect(getCachedWsConfig("ws_1")).toEqual({ region: "us-east", wsUrl: "wss://edge.example/ws" })
  })
})
