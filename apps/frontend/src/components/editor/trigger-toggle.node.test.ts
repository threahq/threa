import { describe, it, expect } from "vitest"
import { shouldRemoveTriggerOnToggle, type SuggestionPluginState, type TriggerSelection } from "./trigger-toggle"

function createSuggestionState(overrides?: Partial<SuggestionPluginState>): SuggestionPluginState {
  return {
    active: true,
    range: { from: 10, to: 11 },
    query: "",
    text: ":",
    ...overrides,
  }
}

function createSelection(overrides?: Partial<TriggerSelection>): TriggerSelection {
  return {
    from: 11,
    to: 11,
    empty: true,
    ...overrides,
  }
}

describe("shouldRemoveTriggerOnToggle", () => {
  it("returns true when trigger suggestion is active with an empty query", () => {
    const result = shouldRemoveTriggerOnToggle(":", createSuggestionState(), createSelection())
    expect(result).toBe(true)
  })

  it("returns false when suggestion query is not empty", () => {
    const result = shouldRemoveTriggerOnToggle(":", createSuggestionState({ query: "sm" }), createSelection())
    expect(result).toBe(false)
  })
})
