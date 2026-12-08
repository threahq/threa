import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "export const gap = (tail, incoming) => Number(incoming.broadcastSequence) > Number(tail.latestBroadcastSequence) + 1",
    flagged: true,
    why: "the stream-sync tail-gap comparison before it moved",
  },
  {
    code: "export const slot = (event) => BigInt(event?.broadcastSequence ?? '0')",
    flagged: true,
    why: "BigInt over an optional-chained read with a fallback",
  },
  {
    code: "export const slot = (event) => Number.parseInt(event.broadcastSequence as string, 10)",
    flagged: true,
    why: "Number.parseInt through a type assertion",
  },
  {
    code: "export const slot = (event) => +event.broadcastSequence!",
    flagged: true,
    why: "unary plus coercion",
  },
  {
    code: "export const older = (a, b) => a.broadcastSequence < b.broadcastSequence",
    flagged: true,
    why: "a raw string comparison of two slots",
  },
  {
    code: "export const stamped = (event) => event.broadcastSequence != null && event.broadcastSequence === other.broadcastSequence",
    flagged: false,
    why: "presence and identity checks carry no gap arithmetic",
  },
  {
    code: "export const latest = (recent) => recent.find((event) => event.broadcastSequence != null)?.broadcastSequence ?? null",
    flagged: false,
    why: "reading the stored slot through as a string",
  },
  {
    code: "export const next = (event) => Number(event.sequence) + 1",
    flagged: false,
    why: "global sequence arithmetic is not the broadcast chain",
  },
]

test("flags broadcast-sequence arithmetic outside contiguity.ts", () => {
  const { actual, expected } = lintCases("no-broadcast-sequence-arithmetic", CASES)

  expect(actual).toEqual(expected)
})
