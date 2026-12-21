import type { ModelMessage, TextPart } from "ai"

export const TURN_CONTEXT_HEADER = "[Context for this turn, from Threa, not from anyone in the conversation.]"

const STANDING_DIVIDER = "[Standing context. A section left out here still holds as last given in an earlier turn:]"

const RECALLED_DIVIDER = "[Recalled for this turn. Still true when not repeated later:]"

const NO_LONGER_APPLIES = "No longer applies."

export interface TurnContext {
  purpose: string[]
  state: string[]
  recalled: string[]
}

function headingOf(section: string): string {
  return section.split("\n", 1)[0]!
}

function lapsed(heading: string): string {
  return `${heading}\n\n${NO_LONGER_APPLIES}`
}

function storedContext(message: ModelMessage): TurnContext {
  const stored: TurnContext = { purpose: [], state: [], recalled: [] }
  if (!isTurnContextMessage(message) || typeof message.content === "string") return stored
  let region = stored.purpose
  for (const part of message.content.slice(1)) {
    if (part.type !== "text") continue
    if (part.text === STANDING_DIVIDER) region = stored.state
    else if (part.text === RECALLED_DIVIDER) region = stored.recalled
    else region.push(part.text)
  }
  return stored
}

export function turnContextMessage(context: TurnContext, replayed: ModelMessage[]): ModelMessage[] {
  const stored = replayed.map(storedContext)
  const lastGiven = new Map(stored.flatMap((turn) => turn.state).map((section) => [headingOf(section), section]))
  const alreadyRecalled = new Set(stored.flatMap((turn) => turn.recalled))

  const current = new Map(context.state.map((section) => [headingOf(section), section]))
  const state = [
    ...[...current].filter(([heading, section]) => lastGiven.get(heading) !== section).map(([, section]) => section),
    ...[...lastGiven]
      .filter(([heading, section]) => !current.has(heading) && section !== lapsed(heading))
      .map(([heading]) => lapsed(heading)),
  ]
  const recalled = context.recalled.filter((section) => !alreadyRecalled.has(section))
  if (context.purpose.length === 0 && state.length === 0 && recalled.length === 0) return []

  const texts = [
    TURN_CONTEXT_HEADER,
    ...context.purpose,
    ...(state.length > 0 ? [STANDING_DIVIDER, ...state] : []),
    ...(recalled.length > 0 ? [RECALLED_DIVIDER, ...recalled] : []),
  ]
  const content: TextPart[] = texts.map((text) => ({ type: "text", text }))
  return [{ role: "user", content }]
}

export function isTurnContextMessage(message: ModelMessage): boolean {
  if (message.role !== "user" || typeof message.content === "string") return false
  const [first] = message.content
  return first?.type === "text" && first.text === TURN_CONTEXT_HEADER
}
