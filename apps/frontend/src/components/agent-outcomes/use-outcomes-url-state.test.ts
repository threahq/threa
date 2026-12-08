import { createElement } from "react"
import { MemoryRouter } from "react-router-dom"
import { act, renderHook } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { useExplorerUrlState } from "@/components/attachment-explorer/use-explorer-url-state"
import {
  OUTCOMES_PARAM,
  readOutcomesFiltersFromParams,
  useOutcomesUrlState,
  writeOutcomesFiltersToParams,
} from "./use-outcomes-url-state"

describe("readOutcomesFiltersFromParams", () => {
  it("parses every param", () => {
    const params = new URLSearchParams(
      "agenda=&aStreams=str_design,str_strategy&aState=settled&aKind=delegation&aq=migration&aSelected=deleg_1"
    )
    expect(readOutcomesFiltersFromParams(params)).toEqual({
      streamIds: ["str_design", "str_strategy"],
      state: "settled",
      kind: "delegation",
      queryText: "migration",
      selectedOutcomeId: "deleg_1",
    })
  })

  it("falls back to the defaults for unknown state and kind values", () => {
    const filters = readOutcomesFiltersFromParams(new URLSearchParams("aState=bogus&aKind=bogus"))
    expect(filters.state).toBe("outstanding")
    expect(filters.kind).toBe(null)
  })
})

describe("writeOutcomesFiltersToParams", () => {
  it("round-trips a full filter object back through the parser", () => {
    const written = writeOutcomesFiltersToParams(new URLSearchParams(), {
      streamIds: ["str_design", "str_strategy"],
      state: "all",
      kind: "follow_up",
      queryText: "migration",
      selectedOutcomeId: "fup_1",
    })
    written.set(OUTCOMES_PARAM, "")

    expect(readOutcomesFiltersFromParams(written)).toEqual({
      streamIds: ["str_design", "str_strategy"],
      state: "all",
      kind: "follow_up",
      queryText: "migration",
      selectedOutcomeId: "fup_1",
    })
  })
})

describe("useOutcomesUrlState", () => {
  it("survives the attachment explorer opening and closing on the same route", () => {
    const { result } = renderHook(
      () => ({
        outcomes: useOutcomesUrlState(),
        explorer: useExplorerUrlState(),
      }),
      {
        wrapper: ({ children }) =>
          createElement(
            MemoryRouter,
            { initialEntries: ["/w/ws_1/agenda?aStreams=str_design&aq=migration&aSelected=fup_7&aKind=follow_up"] },
            children
          ),
      }
    )

    const before = result.current.outcomes.filters

    act(() => result.current.explorer.open({ streamIds: [] }))
    expect(result.current.explorer.isOpen).toBe(true)
    expect(result.current.outcomes.filters).toEqual(before)

    act(() => result.current.explorer.close())
    expect(result.current.explorer.isOpen).toBe(false)
    expect(result.current.outcomes.filters).toEqual(before)
    expect(before).toEqual({
      streamIds: ["str_design"],
      state: "outstanding",
      kind: "follow_up",
      queryText: "migration",
      selectedOutcomeId: "fup_7",
    })
  })
})
