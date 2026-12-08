import { describe, expect, test } from "bun:test"
import { computeDescendants } from "./dev-lifecycle"

describe("computeDescendants", () => {
  const rows = [
    { pid: 10, ppid: 1 }, // dev.ts
    { pid: 20, ppid: 10 }, // bunx wrangler
    { pid: 21, ppid: 20 }, // workerd
    { pid: 30, ppid: 10 }, // bun run frontend
    { pid: 31, ppid: 30 }, // vite (node)
    { pid: 99, ppid: 1 }, // unrelated process
  ]

  test("returns full tree parents-first, so a live parent can't respawn a killed child", () => {
    const order = computeDescendants(rows, [20, 30])
    expect(order).toEqual([20, 21, 30, 31])
  })

  test("never includes processes outside the given roots", () => {
    expect(computeDescendants(rows, [20])).not.toContain(99)
    expect(computeDescendants(rows, [20])).not.toContain(10)
  })
})
