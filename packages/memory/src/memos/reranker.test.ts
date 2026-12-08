import { describe, expect, it, spyOn } from "bun:test"
import { AISpendDeniedError } from "@threahq/agent-runtime"
import { logger } from "@threahq/backend-common"
import { Reranker, sanitizeOrder } from "./reranker"

describe("sanitizeOrder", () => {
  it("appends omitted indices in original order (recall protection)", () => {
    // Model only ranked 2 of 4 candidates; the rest must survive at the tail.
    expect(sanitizeOrder([3, 1], 4)).toEqual([3, 1, 0, 2])
  })

  it("never drops or adds candidates: output is always a full permutation", () => {
    const n = 6
    const result = sanitizeOrder([4, 4, 99, -3, 1], n)
    expect([...result].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5])
  })
})

describe("Reranker", () => {
  it("should keep the pre-rerank order and log the spend denial when the spend gate refuses the call", async () => {
    const warn = spyOn(logger, "warn").mockImplementation(() => logger)
    try {
      const reranker = new Reranker({
        ai: {
          generateObject: async () => {
            throw new AISpendDeniedError(
              { workspaceId: "ws_1", userId: "user_1", functionId: "search-rerank" },
              "operator_disabled"
            )
          },
        } as never,
        subject: "chat messages",
        functionId: "search-rerank",
      })

      const order = await reranker.rerank("q", [{ abstract: "a" }, { abstract: "b" }], { workspaceId: "ws_1" })

      expect(order).toEqual([0, 1])
      expect(warn).toHaveBeenCalledWith(
        { workspaceId: "ws_1", userId: "user_1", functionId: "search-rerank", reason: "operator_disabled" },
        "Rerank denied by AI spend limit; using pre-rerank order"
      )
    } finally {
      warn.mockRestore()
    }
  })
})
