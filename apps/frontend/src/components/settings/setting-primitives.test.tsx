import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import {
  ChoiceSetting,
  FOLD_AT_HEIGHT,
  FoldSetting,
  type FoldChoice,
  NumberField,
  NumberSetting,
  SettingValue,
  SwitchSetting,
  settingIds,
} from "./setting-primitives"
import { settingDef } from "./settings-registry"

function mountFileInsert(onCheckedChange = vi.fn()) {
  render(<SwitchSetting setting="file-insert" checked={false} onCheckedChange={onCheckedChange} />)
  return { onCheckedChange, row: document.getElementById(settingIds("file-insert").row)! }
}

describe("SwitchSetting", () => {
  it("toggles from a tap anywhere on its text and keeps badges out of the switch's name", async () => {
    const user = userEvent.setup()
    const { onCheckedChange } = mountFileInsert()

    await user.click(screen.getByText("Picked files land where you're typing instead of in the tray above."))

    expect({
      toggled: onCheckedChange.mock.calls,
      name: screen.getByRole("switch").getAttribute("aria-labelledby"),
      phones: screen.getByText("Phones") !== null,
    }).toEqual({ toggled: [[true]], name: settingIds("file-insert").label, phones: true })
    expect(screen.getByRole("switch")).toHaveAccessibleName("Insert files at the cursor")
  })
})

describe("SwitchSetting inactive", () => {
  it("keeps the switch focusable, aria-disabled and pointed at the reason, and ignores a press", async () => {
    const onCheckedChange = vi.fn()
    const user = userEvent.setup()
    render(
      <SwitchSetting
        setting="file-insert"
        checked={false}
        onCheckedChange={onCheckedChange}
        inactive="Turn on X first."
      />
    )
    const toggle = screen.getByRole("switch")
    await user.tab()
    await user.keyboard(" ")

    expect({
      focused: document.activeElement === toggle,
      nativeDisabled: (toggle as HTMLButtonElement).disabled,
      ariaDisabled: toggle.getAttribute("aria-disabled"),
      reason: toggle.getAttribute("aria-describedby")?.split(" ").includes(settingIds("file-insert").reason),
      changes: onCheckedChange.mock.calls,
    }).toEqual({ focused: true, nativeDisabled: false, ariaDisabled: "true", reason: true, changes: [] })
  })
})

describe("NumberSetting", () => {
  function mountLedgerRows(onCommit = vi.fn()) {
    render(<NumberSetting setting="board-ledger-rows" value={5} min={1} max={20} onCommit={onCommit} />)
    return { onCommit, field: screen.getByRole("spinbutton", { name: settingDef("board-ledger-rows").label }) }
  }

  it("announces its range without showing it, and keeps an out-of-range entry in the field with an error instead of saving it", async () => {
    const user = userEvent.setup()
    const { onCommit, field } = mountLedgerRows()
    expect(field).toHaveAccessibleDescription(expect.stringContaining("From 1 to 20."))
    expect(screen.queryByText("1–20")).toBeNull()
    await user.clear(field)
    await user.type(field, "99{Enter}")

    expect({
      commits: onCommit.mock.calls,
      value: (field as HTMLInputElement).value,
      invalid: field.getAttribute("aria-invalid"),
      error: screen.getByRole("alert").textContent,
    }).toEqual({ commits: [], value: "99", invalid: "true", error: "Enter a whole number from 1 to 20." })
    expect(field).toHaveAccessibleDescription(expect.stringContaining("Enter a whole number from 1 to 20."))
  })

  it("rejects a fraction or a blank, and saves once the entry is fixed", async () => {
    const user = userEvent.setup()
    const { onCommit, field } = mountLedgerRows()
    await user.clear(field)
    await user.type(field, "2.5")
    await user.tab()
    const afterFraction = screen.queryByRole("alert")?.textContent
    await user.clear(field)
    await user.type(field, "12")
    const whileFixed = screen.queryByRole("alert")
    await user.tab()

    expect({
      afterFraction,
      whileFixed,
      commits: onCommit.mock.calls,
      invalid: field.getAttribute("aria-invalid"),
    }).toEqual({
      afterFraction: "Enter a whole number from 1 to 20.",
      whileFixed: null,
      commits: [[12]],
      invalid: null,
    })
  })
})

describe("NumberSetting drafts", () => {
  function mount(onCommit = vi.fn()) {
    const view = render(<NumberSetting setting="board-ledger-rows" value={5} min={1} max={20} onCommit={onCommit} />)
    const field = screen.getByRole("spinbutton", { name: settingDef("board-ledger-rows").label }) as HTMLInputElement
    return { onCommit, field, unmount: view.unmount }
  }

  it("saves a valid draft when it closes without a blur, and drops an invalid one", async () => {
    const user = userEvent.setup()
    const valid = mount()
    await user.clear(valid.field)
    await user.type(valid.field, "12")
    valid.unmount()
    const invalid = mount()
    await user.clear(invalid.field)
    await user.type(invalid.field, "99")
    invalid.unmount()

    expect({ valid: valid.onCommit.mock.calls, invalid: invalid.onCommit.mock.calls }).toEqual({
      valid: [[12]],
      invalid: [],
    })
  })

  it("reverts a typed draft on Escape without letting the window see the key", async () => {
    const user = userEvent.setup()
    const { onCommit, field } = mount()
    await user.clear(field)
    await user.type(field, "99")
    const outerEscape = vi.fn()
    document.addEventListener("keydown", outerEscape, { capture: true })
    await user.keyboard("{Escape}")
    const afterRevert = { value: field.value, alert: screen.queryByRole("alert"), outer: outerEscape.mock.calls.length }
    await user.keyboard("{Escape}")
    document.removeEventListener("keydown", outerEscape, { capture: true })
    await user.tab()

    expect({
      afterRevert,
      cleanEscapeReachesWindow: outerEscape.mock.calls.length,
      commits: onCommit.mock.calls,
    }).toEqual({
      afterRevert: { value: "5", alert: null, outer: 0 },
      cleanEscapeReachesWindow: 1,
      commits: [],
    })
  })
})

describe("FoldSetting", () => {
  it("is one segmented choice with the height a row of its own, which picks Taller than only through a valid commit", async () => {
    const user = userEvent.setup()
    const onChoiceChange = vi.fn()
    const onCommit = vi.fn()
    function Harness() {
      const [choice, setChoice] = useState<FoldChoice>("never")
      return (
        <FoldSetting
          setting="board-card-collapse"
          atSetting="board-card-collapse-at"
          noun={{ one: "card", many: "cards" }}
          choice={choice}
          onChoiceChange={(next) => {
            onChoiceChange(next)
            setChoice(next)
          }}
          value={450}
          min={100}
          max={2000}
          unit="px"
          onCommit={(height) => {
            onCommit(height)
            setChoice(FOLD_AT_HEIGHT)
          }}
        />
      )
    }
    render(<Harness />)
    const height = screen.getByRole("spinbutton", { name: settingDef("board-card-collapse-at").label })
    await user.clear(height)
    await user.keyboard("{Escape}")
    await user.type(height, "50")
    await user.tab()
    const invalid = screen.getByRole("radio", { name: "Taller than" }).getAttribute("data-state")
    await user.clear(height)
    await user.type(height, "900")
    await user.tab()

    expect({
      options: screen.getAllByRole("radio").map((radio) => radio.textContent),
      invalid,
      at: screen.getByRole("radio", { name: "Taller than" }).getAttribute("data-state"),
      commits: onCommit.mock.calls,
      choices: onChoiceChange.mock.calls,
      heightRow: height.closest(`#${settingIds("board-card-collapse-at").row}`) !== null,
      dependent: height.closest(`[data-dependents-of="board-card-collapse"]`) !== null,
    }).toEqual({
      options: ["Never", "Taller than"],
      invalid: "unchecked",
      at: "checked",
      commits: [[900]],
      choices: [],
      heightRow: true,
      dependent: true,
    })
    expect(screen.getByText("Cards over the limit below start collapsed.")).toBeInTheDocument()
  })
})

describe("radio list option target", () => {
  it("chooses an option from its label, but not from a trailing field, which stays outside the label", async () => {
    const user = userEvent.setup()
    const onValueChange = vi.fn()
    render(
      <ChoiceSetting<"none" | "count">
        setting="link-preview-count"
        variant="list"
        value="none"
        onValueChange={onValueChange}
        options={[
          { value: "none", label: "None", description: "Previews start collapsed." },
          {
            value: "count",
            label: "First",
            description: "Later links start collapsed.",
            trailing: <NumberField id="count" aria-label="How many" value={3} min={1} max={50} onCommit={vi.fn()} />,
          },
        ]}
      />
    )
    const count = screen.getByRole("spinbutton", { name: "How many" })
    await user.click(count)
    const afterFieldClick = onValueChange.mock.calls.length
    await user.click(screen.getByRole("radio", { name: "First" }).closest("label")!)

    expect({
      fieldInLabel: count.closest("label") !== null,
      afterFieldClick,
      choices: onValueChange.mock.calls,
    }).toEqual({ fieldInLabel: false, afterFieldClick: 0, choices: [["count"]] })
  })
})

describe("one value grammar", () => {
  it("keeps a read-only value on one line, and a clipped one opens to its whole text from a click, a tap or the keyboard, with no hover title", async () => {
    const user = userEvent.setup()
    const value = "a.very.long.address@an-even-longer-company-domain.example"
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return this.textContent === value ? 500 : 0
    })
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200)
    render(
      <>
        <SettingValue id="email">{value}</SettingValue>
        <SettingValue id="region">EU</SettingValue>
      </>
    )
    const clipped = screen.getByRole("button", { name: value })
    const before = { expanded: clipped.getAttribute("aria-expanded"), title: clipped.getAttribute("title") }
    clipped.focus()
    await user.keyboard("{Enter}")

    expect({
      before,
      after: clipped.getAttribute("aria-expanded"),
      region: { button: screen.queryByRole("button", { name: "EU" }), title: document.getElementById("region")?.title },
    }).toEqual({
      before: { expanded: "false", title: null },
      after: "true",
      region: { button: null, title: "" },
    })
    vi.restoreAllMocks()
  })
})
