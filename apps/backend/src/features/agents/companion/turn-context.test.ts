import { describe, expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import { TURN_CONTEXT_HEADER, turnContextMessage, type TurnContext } from "./turn-context"

const ORIGIN = "## Discussion This Thread Was Spawned From\n\nKim: should we ship on Friday?"
const STANDING = "[Standing context. A section left out here still holds as last given in an earlier turn:]"
const MENTION = "## Invocation Context\n\nYou were mentioned by Kim."
const time = (minute: number) => `## Current Time\n\n10:${String(minute).padStart(2, "0")}`

function runTurns(contexts: TurnContext[]): string[][] {
  const history: ModelMessage[] = []
  return contexts.map((context, turn) => {
    const opening = turnContextMessage(context, history)
    history.push(...opening, { role: "user", content: `question ${turn}` }, { role: "assistant", content: "answer" })
    const [message] = opening
    if (!message || typeof message.content === "string") return []
    return message.content.flatMap((part) => (part.type === "text" ? [part.text] : []))
  })
}

describe("turnContextMessage", () => {
  test("should give an unchanged section once across ten turns while the time goes in every turn", () => {
    const sent = runTurns(
      Array.from({ length: 10 }, (_, turn) => ({ state: [ORIGIN, time(turn)], recalled: [], purpose: [] }))
    )

    expect(sent).toEqual(
      Array.from({ length: 10 }, (_, turn) =>
        turn === 0 ? [TURN_CONTEXT_HEADER, STANDING, ORIGIN, time(0)] : [TURN_CONTEXT_HEADER, STANDING, time(turn)]
      )
    )
  })

  test("should give a section again when it changes, including back to a value an older turn gave", () => {
    const device = (layout: string) => `## Device\n\nLast seen on the ${layout} layout.`

    const sent = runTurns([
      { state: [device("desktop")], recalled: [], purpose: [] },
      { state: [device("mobile")], recalled: [], purpose: [] },
      { state: [device("desktop")], recalled: [], purpose: [] },
    ])

    expect(sent).toEqual([
      [TURN_CONTEXT_HEADER, STANDING, device("desktop")],
      [TURN_CONTEXT_HEADER, STANDING, device("mobile")],
      [TURN_CONTEXT_HEADER, STANDING, device("desktop")],
    ])
  })

  test("should say once that a section no longer applies when it disappears, and give it again when it returns", () => {
    const sent = runTurns([
      { state: [ORIGIN, time(0)], recalled: [], purpose: [] },
      { state: [time(1)], recalled: [], purpose: [] },
      { state: [time(2)], recalled: [], purpose: [] },
      { state: [ORIGIN, time(3)], recalled: [], purpose: [] },
    ])

    expect(sent).toEqual([
      [TURN_CONTEXT_HEADER, STANDING, ORIGIN, time(0)],
      [TURN_CONTEXT_HEADER, STANDING, time(1), "## Discussion This Thread Was Spawned From\n\nNo longer applies."],
      [TURN_CONTEXT_HEADER, STANDING, time(2)],
      [TURN_CONTEXT_HEADER, STANDING, ORIGIN, time(3)],
    ])
  })

  test("should recall a memo once and leave it standing when a later turn recalls nothing", () => {
    const memo = '## Recalled from memory\n\n<memo id="memo_1">Kim is allergic to nuts.</memo>'

    const sent = runTurns([
      { state: [time(0)], recalled: [memo], purpose: [] },
      { state: [time(1)], recalled: [memo], purpose: [] },
      { state: [time(2)], recalled: [], purpose: [] },
    ])

    expect(sent).toEqual([
      [TURN_CONTEXT_HEADER, STANDING, time(0), "[Recalled for this turn. Still true when not repeated later:]", memo],
      [TURN_CONTEXT_HEADER, STANDING, time(1)],
      [TURN_CONTEXT_HEADER, STANDING, time(2)],
    ])
  })

  test("should give a section again when the turn that carried it is no longer replayed", () => {
    const [first] = turnContextMessage({ state: [ORIGIN, time(0)], recalled: [], purpose: [] }, [])

    const afterCompaction = turnContextMessage({ state: [ORIGIN, time(1)], recalled: [], purpose: [] }, [
      { role: "user", content: "[Summary of earlier turns]" },
    ])
    const stillReplayed = turnContextMessage({ state: [ORIGIN, time(1)], recalled: [], purpose: [] }, [first!])

    expect({ afterCompaction, stillReplayed }).toEqual({
      afterCompaction: [
        {
          role: "user",
          content: [TURN_CONTEXT_HEADER, STANDING, ORIGIN, time(1)].map((text) => ({ type: "text", text })),
        },
      ],
      stillReplayed: [
        { role: "user", content: [TURN_CONTEXT_HEADER, STANDING, time(1)].map((text) => ({ type: "text", text })) },
      ],
    })
  })

  test("should say why she was called in every turn, even when it reads the same, and never mark it as lapsed", () => {
    const followUp = "## Scheduled Follow-up\n\nYou asked to check back on the launch."

    const sent = runTurns([
      { purpose: [MENTION], state: [ORIGIN], recalled: [] },
      { purpose: [MENTION], state: [ORIGIN], recalled: [] },
      { purpose: [followUp], state: [ORIGIN], recalled: [] },
    ])

    expect(sent).toEqual([
      [TURN_CONTEXT_HEADER, MENTION, STANDING, ORIGIN],
      [TURN_CONTEXT_HEADER, MENTION],
      [TURN_CONTEXT_HEADER, followUp],
    ])
  })
})
