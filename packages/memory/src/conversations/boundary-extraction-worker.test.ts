import { describe, expect, it } from "bun:test"
import { PLACEMENT_WAIT_CAP_MS, PLACEMENT_WAIT_STEP_MS } from "./boundary-extraction/config"
import { deferWaitingPlacement, PlacementNotYetError } from "./boundary-extraction-worker"

describe("deferWaitingPlacement", () => {
  it("should wait one step per message ahead, up to the cap, and leave every other failure to the queue", () => {
    const delayFor = (ahead: number) => deferWaitingPlacement(new PlacementNotYetError(ahead, "stream_root"))

    expect({
      oneAhead: delayFor(1),
      threeAhead: delayFor(3),
      atCap: delayFor(PLACEMENT_WAIT_CAP_MS / PLACEMENT_WAIT_STEP_MS),
      fiveHundredAhead: delayFor(500),
      otherFailure: deferWaitingPlacement(new Error("provider down")),
    }).toEqual({
      oneAhead: PLACEMENT_WAIT_STEP_MS,
      threeAhead: 3 * PLACEMENT_WAIT_STEP_MS,
      atCap: PLACEMENT_WAIT_CAP_MS,
      fiveHundredAhead: PLACEMENT_WAIT_CAP_MS,
      otherFailure: null,
    })
  })
})
