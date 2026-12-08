import { describe, expect, it, mock, spyOn } from "bun:test"
import { SearchRefiner, type SearchRefineInput } from "./refine"

import { logger } from "@threahq/backend-common"
import type { SearchCluster } from "./clusters"

function cluster(overrides: Partial<SearchCluster> = {}): SearchCluster {
  return {
    conversation: null,
    streamId: "stream_1",
    matchedVia: ["message"],
    hits: [],
    memoIds: [],
    score: 1,
    ...overrides,
  }
}

const input: SearchRefineInput = {
  query: "deploy",
  refines: ["only decisions"],
  clusters: [cluster(), cluster(), cluster()],
  memos: [],
  context: { workspaceId: "ws_1", userId: "usr_1" },
}

describe("SearchRefiner", () => {
  it("should map 1-based row numbers to cluster indexes, dropping unknown and repeated ones", async () => {
    const generateObject = mock(async () => ({ value: { keep: [3, 1, 3, 0, 9], note: "  Kept the decisions. " } }))
    const refiner = new SearchRefiner({ ai: { generateObject } as never })

    const result = await refiner.refine(input)

    expect(result).toEqual({ keep: [2, 0], note: "Kept the decisions." })
    expect(generateObject).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "openrouter:openai/gpt-6-luna",
        telemetry: expect.objectContaining({ functionId: "search-refine" }),
        context: { workspaceId: "ws_1", userId: "usr_1", origin: "system" },
      })
    )
  })

  it("should give up after the timeout, log at debug, and leave the list unrefined", async () => {
    const debug = spyOn(logger, "debug").mockImplementation(() => logger)
    try {
      const refiner = new SearchRefiner({
        timeoutMs: 5,
        ai: {
          generateObject: ({ abortSignal }: { abortSignal: AbortSignal }) =>
            new Promise((_, reject) => abortSignal.addEventListener("abort", () => reject(abortSignal.reason))),
        } as never,
      })

      expect(await refiner.refine(input)).toBeNull()
      expect(debug).toHaveBeenCalledWith({ workspaceId: "ws_1" }, "Search refine timed out; showing the unrefined list")
    } finally {
      debug.mockRestore()
    }
  })
})
