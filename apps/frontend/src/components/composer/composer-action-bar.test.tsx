import { describe, it, expect, vi, afterEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { TooltipProvider } from "@/components/ui/tooltip"
import * as elementWidthModule from "@/hooks/use-element-width"
import { ComposerActionBar, planActionOverflow, planTriggerVisibility } from "./composer-action-bar"

// Mirrors the real bar's secondary actions: array order is the left-to-right
// display order; `collapsePriority` (lower folds first) is independent of it.
const ACTIONS = [
  { key: "expand", collapsePriority: 1 },
  { key: "emoji", collapsePriority: 2 },
  { key: "mention", collapsePriority: 3 },
  { key: "command", collapsePriority: 0 },
  { key: "attach", collapsePriority: 4 },
]

const keys = (list: { key: string }[]) => list.map((a) => a.key)

// 5 pinned controls (Aa + Send + mic + stash + schedule) → reserved = 6 * 34 = 204px.
const PINNED = 5

describe("planActionOverflow", () => {
  it("folds the lowest-priority actions first as the bar narrows", () => {
    // ~360px: room for 4 inline → only the single lowest priority (command) folds.
    const narrow = planActionOverflow(ACTIONS, 360, PINNED)
    expect(keys(narrow.overflow)).toEqual(["command"])
    expect(keys(narrow.inline)).toEqual(["expand", "emoji", "mention", "attach"])

    // ~300px: room for 2 inline → the three lowest priorities fold.
    const narrower = planActionOverflow(ACTIONS, 300, PINNED)
    expect(new Set(keys(narrower.overflow))).toEqual(new Set(["command", "expand", "emoji"]))
    expect(keys(narrower.inline)).toEqual(["mention", "attach"])
  })

  it("folds monotonically — a narrower bar never folds fewer actions", () => {
    let previous = 0
    for (const width of [600, 500, 440, 400, 360, 320, 280, 240, 200]) {
      const { overflow } = planActionOverflow(ACTIONS, width, PINNED)
      expect(overflow.length).toBeGreaterThanOrEqual(previous)
      previous = overflow.length
    }
  })
})

describe("planTriggerVisibility", () => {
  it("drops triggers from the tail only when squeezed past the all-folded minimum", () => {
    // ~170px → 5 slots: 3 reserved (+ Aa Send) leaves room for 2 triggers.
    expect(planTriggerVisibility(170, 3)).toBe(2)
    // ~140px → 4 slots: room for 1 trigger.
    expect(planTriggerVisibility(140, 3)).toBe(1)
    // ~100px → 2 slots: nothing left for triggers, but never negative.
    expect(planTriggerVisibility(100, 3)).toBe(0)
    expect(planTriggerVisibility(40, 3)).toBe(0)
  })

  it("the all-folded bar plus visible triggers fits the width (no spill)", () => {
    const CONTROL_PX = 34
    for (const width of [120, 150, 180, 210, 240, 300]) {
      const visible = planTriggerVisibility(width, 3)
      // Worst case: every action folded, so inline = "+" + Aa + Send + visible triggers.
      const inlineControls = 3 + visible
      expect(inlineControls * CONTROL_PX).toBeLessThanOrEqual(width)
    }
  })
})

describe("squeezed trigger mounting", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("keeps a dropped trigger mounted (hidden) so its shortcut registration survives", () => {
    // 100px → 0 visible triggers (see planTriggerVisibility cases above). The
    // stash trigger must stay in the DOM: the drafts picker registers the
    // empty-composer Cmd/Ctrl+S handler on mount.
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(100)
    render(
      <TooltipProvider>
        <ComposerActionBar
          formatOpen={false}
          onToggleFormat={() => {}}
          onInsertEmoji={() => {}}
          onInsertMention={() => {}}
          onInsertCommand={() => {}}
          onAttachClick={() => {}}
          stashedDraftsTrigger={<button type="button" data-testid="stash-trigger" />}
          sendButton={<button type="button">Send</button>}
        />
      </TooltipProvider>
    )

    const trigger = screen.getByTestId("stash-trigger")
    expect(trigger).toBeInTheDocument()
    expect(trigger).not.toBeVisible()
  })
})

describe("attach action", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderBar(onAttachClick?: () => void) {
    render(
      <TooltipProvider>
        <ComposerActionBar
          formatOpen={false}
          onToggleFormat={() => {}}
          onInsertEmoji={() => {}}
          onInsertMention={() => {}}
          onInsertCommand={() => {}}
          onAttachClick={onAttachClick}
          sendButton={<button type="button">Send</button>}
        />
      </TooltipProvider>
    )
  }

  it("should show no attach control when the host supplies no attach handler", () => {
    renderBar()
    expect(screen.queryByRole("button", { name: "Attach files" })).not.toBeInTheDocument()
  })

  it("should show the attach control when the host supplies an attach handler", () => {
    renderBar(() => {})
    expect(screen.getByRole("button", { name: "Attach files" })).toBeInTheDocument()
  })
})

describe("action side", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderBar(side?: "left" | "right") {
    render(
      <TooltipProvider>
        <ComposerActionBar
          formatOpen={false}
          onToggleFormat={() => {}}
          onInsertEmoji={() => {}}
          onInsertMention={() => {}}
          onInsertCommand={() => {}}
          onAttachClick={() => {}}
          side={side}
          sendButton={<button type="button">Send</button>}
        />
      </TooltipProvider>
    )
    // The mirror is a flex-direction flip, so the class on the row is the only
    // signal jsdom can see — it has no layout to measure.
    return screen.getByRole("button", { name: "Formatting" }).parentElement
  }

  it("anchors the overflow menu to the edge the '+' trigger moved to", async () => {
    // 170px folds every collapsible action, so the "+" trigger renders.
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(170)
    renderBar("left")
    await userEvent.click(screen.getByRole("button", { name: "More actions" }))
    expect(screen.getByRole("menu")).toHaveAttribute("data-align", "end")
  })
})

describe("open to the side", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function renderBar(sideHref?: string) {
    render(
      <MemoryRouter>
        <TooltipProvider>
          <ComposerActionBar
            formatOpen={false}
            onToggleFormat={() => {}}
            onInsertEmoji={() => {}}
            onInsertMention={() => {}}
            onInsertCommand={() => {}}
            expandHref="/?panel=compose:stream_1**"
            sideHref={sideHref}
            sendButton={<button type="button">Send</button>}
          />
        </TooltipProvider>
      </MemoryRouter>
    )
  }

  it("should offer opening the editor beside the page next to expand when the host supplies where", () => {
    renderBar("/?panel=compose:stream_1")
    expect(screen.getByRole("link", { name: "Open to the side" })).toHaveAttribute("href", "/?panel=compose:stream_1")
  })

  it("should offer only expand when the host supplies nowhere to open beside", () => {
    renderBar()
    expect(screen.queryByRole("link", { name: "Open to the side" })).not.toBeInTheDocument()
  })
})
