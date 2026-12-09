import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, render } from "@testing-library/react"
import { createMemoryRouter, RouterProvider } from "react-router-dom"
import { spyOnExport } from "@/test/spy"
import * as contextsModule from "@/contexts"
import { PanelProvider, usePaneShortcutQueue } from "@/contexts"
import { PaneShortcuts } from "./pane-shortcuts"

const STREAM = "/s/stream_1"
let queue: ReturnType<typeof usePaneShortcutQueue> | null = null

function QueueProbe() {
  queue = usePaneShortcutQueue()
  return null
}

function mount() {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <PanelProvider>
            <PaneShortcuts />
            <QueueProbe />
          </PanelProvider>
        ),
      },
    ],
    { initialEntries: [STREAM] }
  )
  render(<RouterProvider router={router} />)
}

function pressClosePane(repeat: boolean): boolean {
  const event = new KeyboardEvent("keydown", { key: "w", code: "KeyW", altKey: true, repeat, cancelable: true })
  act(() => {
    document.dispatchEvent(event)
  })
  return event.defaultPrevented
}

beforeEach(() => {
  spyOnExport(contextsModule, "usePreferences").mockReturnValue((() => ({ preferences: {} })) as never)
})

afterEach(() => {
  window.history.replaceState(null, "", "/")
  queue = null
  vi.restoreAllMocks()
})

describe("PaneShortcuts", () => {
  it("should swallow a held close-pane repeat when no pane is left to close", () => {
    window.history.replaceState(null, "", STREAM)
    mount()

    expect({ firstPress: pressClosePane(false), heldRepeat: pressClosePane(true) }).toEqual({
      firstPress: false,
      heldRepeat: true,
    })
  })

  it("should swallow held repeats without queueing them when the page is behind the URL", () => {
    window.history.replaceState(null, "", `${STREAM}?panel=conv:a`)
    mount()

    const prevented = [pressClosePane(false), pressClosePane(true), pressClosePane(true)]

    expect({ prevented, pending: queue!.current.pending }).toEqual({
      prevented: [true, true, true],
      pending: ["closePane"],
    })
  })
})
