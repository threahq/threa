import { afterEach, describe, expect, it } from "vitest"
import {
  getReferenceSource,
  registerReferenceSource,
  resetReferenceSourceStoreCache,
  type ReferenceSource,
} from "./reference-source-store"

function source(text: string, revision: number): ReferenceSource {
  return {
    contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] },
    revision,
    contentMarkdown: text,
  }
}

describe("reference source store", () => {
  afterEach(() => resetReferenceSourceStoreCache())

  it("should keep the remaining surface source when the other copy of the same message unmounts", () => {
    const timeline = source("timeline copy", 1)
    const thread = source("thread copy", 2)
    const unregisterTimeline = registerReferenceSource("msg_1", timeline)
    const unregisterThread = registerReferenceSource("msg_1", thread)

    unregisterThread()
    const afterThreadCloses = getReferenceSource("msg_1")
    const unregisterThreadAgain = registerReferenceSource("msg_1", thread)
    unregisterTimeline()
    const afterTimelineUnmounts = getReferenceSource("msg_1")
    unregisterThreadAgain()

    expect({ afterThreadCloses, afterTimelineUnmounts, afterBoth: getReferenceSource("msg_1") }).toEqual({
      afterThreadCloses: timeline,
      afterTimelineUnmounts: thread,
      afterBoth: null,
    })
  })
})
