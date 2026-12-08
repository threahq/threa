import { describe, test, expect } from "bun:test"
import { calculateBackoffMs } from "@threahq/backend-common"

describe("calculateBackoffMs", () => {
  test("should calculate exponential backoff without jitter when random=0", () => {
    const results = [1, 2, 3, 4, 5].map((retryCount) =>
      calculateBackoffMs({ baseMs: 1000, retryCount, random: () => 0 })
    )

    expect(results).toEqual([
      1000, // 1000 * 2^0 = 1000
      2000, // 1000 * 2^1 = 2000
      4000, // 1000 * 2^2 = 4000
      8000, // 1000 * 2^3 = 8000
      16000, // 1000 * 2^4 = 16000
    ])
  })

  test("should cap at maxMs", () => {
    const result = calculateBackoffMs({
      baseMs: 1000,
      retryCount: 20, // Would be 1000 * 2^19 = huge
      maxMs: 30000,
      random: () => 0,
    })

    expect(result).toBe(30000)
  })
})
