import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, fireEvent } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { BoardSettings } from "./inbox-settings"
import { settingDef } from "./settings-registry"
import * as contextsModule from "@/contexts"
import * as boardViewsModule from "@/hooks/use-board-views"
import { BOARD_LEDGER_ROWS_MAX, BOARD_LEDGER_ROWS_MIN } from "@threahq/types"

const WS = "ws_1"

function mount(preferences: Record<string, unknown> = {}, { openLedger = true } = {}) {
  const updatePreference = vi.fn()
  const updatePreferences = vi.fn()
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences: { accessibility: {}, ...preferences },
    updatePreference,
    updatePreferences,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
  vi.spyOn(boardViewsModule, "useBoardViews").mockReturnValue({ data: [] } as unknown as ReturnType<
    typeof boardViewsModule.useBoardViews
  >)
  vi.spyOn(boardViewsModule, "useBoardHome").mockReturnValue({ view: null } as unknown as ReturnType<
    typeof boardViewsModule.useBoardHome
  >)
  render(
    <MemoryRouter initialEntries={[`/w/${WS}/settings`]}>
      <Routes>
        <Route path="/w/:workspaceId/settings" element={<BoardSettings />} />
      </Routes>
    </MemoryRouter>
  )
  if (openLedger) fireEvent.click(screen.getByRole("button", { name: /Older messages on cards/ }))
  return { updatePreference, updatePreferences }
}

const fullTail = () => screen.getByRole("spinbutton", { name: settingDef("board-full-tail").label }) as HTMLInputElement
const ledgerRows = () =>
  screen.getByRole("spinbutton", { name: settingDef("board-ledger-rows").label }) as HTMLInputElement
const leadLine = () => screen.getByRole("spinbutton", { name: settingDef("board-lead-line").label }) as HTMLInputElement

describe("BoardSettings — board", () => {
  beforeEach(() => vi.restoreAllMocks())
  afterEach(() => vi.restoreAllMocks())

  it("commits each number on blur", () => {
    const { updatePreference } = mount()

    fireEvent.change(fullTail(), { target: { value: "3" } })
    fireEvent.blur(fullTail())
    fireEvent.change(ledgerRows(), { target: { value: "40" } })
    fireEvent.blur(ledgerRows())
    fireEvent.change(leadLine(), { target: { value: "200" } })
    fireEvent.blur(leadLine())

    expect(updatePreference.mock.calls).toEqual([
      ["boardFullTailCount", 3],
      ["boardLedgerRows", 40],
      ["boardLeadLineLength", 200],
    ])
  })

  it("keeps an out-of-range entry with an error naming the range instead of writing it", () => {
    const { updatePreference } = mount()

    fireEvent.change(ledgerRows(), { target: { value: "9999" } })
    fireEvent.blur(ledgerRows())

    expect({
      writes: updatePreference.mock.calls,
      value: ledgerRows().value,
      error: screen.getByRole("alert").textContent,
    }).toEqual({
      writes: [],
      value: "9999",
      error: `Enter a whole number from ${BOARD_LEDGER_ROWS_MIN} to ${BOARD_LEDGER_ROWS_MAX}.`,
    })
  })

  it("picks Taller than in the same write as a valid fold height typed under Never", () => {
    const { updatePreference, updatePreferences } = mount({
      boardCardCollapseEnabled: false,
      boardCardCollapseAtHeight: 450,
      boardCardCollapseToHeight: 300,
    })
    const at = screen.getByRole("spinbutton", { name: settingDef("board-card-collapse-at").label })
    fireEvent.change(at, { target: { value: "500" } })
    fireEvent.blur(at)

    expect({ picked: updatePreference.mock.calls, heights: updatePreferences.mock.calls }).toEqual({
      picked: [],
      heights: [[{ boardCardCollapseEnabled: true, boardCardCollapseAtHeight: 500, boardCardCollapseToHeight: 300 }]],
    })
  })
})
