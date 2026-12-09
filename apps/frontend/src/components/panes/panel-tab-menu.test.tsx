import { describe, expect, it, vi } from "vitest"
import { MemoryRouter } from "react-router-dom"
import { fireEvent, render, screen } from "@/test"
import { PanelProvider } from "@/contexts"
import { PanelTabMenu } from "./panel-tab-menu"

describe("PanelTabMenu", () => {
  it("should swallow the pointerup that ends the press which opened the menu", async () => {
    const onSelect = vi.fn()
    render(
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <PanelProvider>
          <PanelTabMenu items={[{ id: "one", label: "Close", onSelect }]}>
            <button type="button">Tab</button>
          </PanelTabMenu>
        </PanelProvider>
      </MemoryRouter>
    )

    fireEvent.contextMenu(screen.getByRole("button", { name: "Tab" }), { buttons: 2 })
    fireEvent.pointerUp(await screen.findByRole("menuitem", { name: "Close" }), { button: 2 })

    expect({ selected: onSelect.mock.calls.length, menuOpen: screen.queryByRole("menu") !== null }).toEqual({
      selected: 0,
      menuOpen: true,
    })
  })
})
