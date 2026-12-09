import { describe, test, expect } from "bun:test"
import { EVENT_TYPES, TIMELINE_BROADCAST_EVENT_TYPES, type EventType } from "./constants"
import { STREAM_ROW_SPEC } from "./stream-rows"

function typesWhere(predicate: (type: EventType) => boolean): Set<EventType> {
  return new Set(EVENT_TYPES.filter(predicate))
}

describe("STREAM_ROW_SPEC", () => {
  test("broadcastSlot mirrors TIMELINE_BROADCAST_EVENT_TYPES (INV-61)", () => {
    expect(typesWhere((t) => STREAM_ROW_SPEC[t].broadcastSlot)).toEqual(new Set(TIMELINE_BROADCAST_EVENT_TYPES))
  })

  test("a grouped or patched row is never also its own standalone row", () => {
    for (const type of EVENT_TYPES) {
      const spec = STREAM_ROW_SPEC[type]
      if (spec.grouping !== null || spec.patchesRow) expect(spec.rendersAsOwnRow).toBe(false)
    }
  })
})
