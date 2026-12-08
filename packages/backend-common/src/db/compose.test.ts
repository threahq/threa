import { describe, expect, test } from "bun:test"
import { sql } from "squid/pg"
import { composeSql } from "./compose"

describe("composeSql", () => {
  test("renumbers multiple fragments so placeholders never collide", () => {
    // Both fragments use $1 internally; composing must renumber each to a
    // distinct outer placeholder.
    const first = sql`a = ${"A"}`
    const second = sql`b = ${"B"}`
    const query = composeSql`WHERE ${first} OR ${second} OR c = ${"C"}`
    expect(query).toEqual({
      text: "WHERE a = $1 OR b = $2 OR c = $3",
      values: ["A", "B", "C"],
    })
  })

  test("renumbers a fragment that holds multiple placeholders, including multi-digit offsets", () => {
    // Outer query first emits 9 plain values, then a fragment whose own
    // placeholders are $1 and $2 — they must shift to $10 and $11.
    const fragment = sql`x = ${"X"} AND y = ${"Y"}`
    const query = composeSql`SELECT ${1}, ${2}, ${3}, ${4}, ${5}, ${6}, ${7}, ${8}, ${9} WHERE ${fragment}`
    expect(query).toEqual({
      text: "SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9 WHERE x = $10 AND y = $11",
      values: [1, 2, 3, 4, 5, 6, 7, 8, 9, "X", "Y"],
    })
  })

  test("a composed fragment can itself be re-composed (nested composition)", () => {
    // composeSql output is QueryConfig-shaped, so it splices into another
    // composeSql call exactly like a squid fragment does.
    const inner = composeSql`id = ${"s_1"}`
    const outer = composeSql`SELECT 1 WHERE ws = ${"ws_1"} AND ${inner} AND tier = ${"gold"}`
    expect(outer).toEqual({
      text: "SELECT 1 WHERE ws = $1 AND id = $2 AND tier = $3",
      values: ["ws_1", "s_1", "gold"],
    })
  })
})
