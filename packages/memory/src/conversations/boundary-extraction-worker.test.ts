import { describe, expect, it } from "bun:test"
import { PLACEMENT_WAIT_FALLBACK_MS } from "./boundary-extraction/config"
import { deferWaitingPlacement, PlacementNotYetError } from "./boundary-extraction-worker"

describe("deferWaitingPlacement", () => {
  it("should defer a message waiting its turn by the fallback and leave every other failure to the queue", () => {
    expect({
      waiting: deferWaitingPlacement(new PlacementNotYetError("stream_root")),
      otherFailure: deferWaitingPlacement(new Error("provider down")),
    }).toEqual({
      waiting: PLACEMENT_WAIT_FALLBACK_MS,
      otherFailure: null,
    })
  })
})
