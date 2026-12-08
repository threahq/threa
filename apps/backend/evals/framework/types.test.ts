import { describe, expect, test } from "bun:test"
import { createSpendGuard } from "./types"

describe("createSpendGuard", () => {
  test("aborts once spend reaches the budget", () => {
    const spend = createSpendGuard(1)

    spend.add(0.6)
    expect(spend.signal.aborted).toBe(false)
    spend.add(0.4)

    expect(spend.signal.aborted).toBe(true)
    expect((spend.signal.reason as Error).message).toBe("Spent $1.00, reaching the $1 budget: run stopped")
  })
})
