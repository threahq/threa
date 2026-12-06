import { describe, it, expect, vi, afterEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { getEmojiArtUrl } from "@threahq/types"
import { TooltipProvider } from "@/components/ui/tooltip"
import { EmojiProvider } from "@/lib/markdown/emoji-context"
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
  it("keeps everything inline before the first measurement (width 0)", () => {
    const { inline, overflow } = planActionOverflow(ACTIONS, 0, PINNED)
    expect(keys(inline)).toEqual(keys(ACTIONS))
    expect(overflow).toHaveLength(0)
  })

  it("keeps everything inline on a roomy bar", () => {
    const { inline, overflow } = planActionOverflow(ACTIONS, 2000, PINNED)
    expect(keys(inline)).toEqual(keys(ACTIONS))
    expect(overflow).toHaveLength(0)
  })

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

  it("preserves display order within both the inline and overflow lists", () => {
    const { inline, overflow } = planActionOverflow(ACTIONS, 300, PINNED)
    // Each result is a subsequence of the original display order.
    expect(keys(inline)).toEqual(keys(ACTIONS).filter((k) => keys(inline).includes(k)))
    expect(keys(overflow)).toEqual(keys(ACTIONS).filter((k) => keys(overflow).includes(k)))
  })

  it("folds monotonically — a narrower bar never folds fewer actions", () => {
    let previous = 0
    for (const width of [600, 500, 440, 400, 360, 320, 280, 240, 200]) {
      const { overflow } = planActionOverflow(ACTIONS, width, PINNED)
      expect(overflow.length).toBeGreaterThanOrEqual(previous)
      previous = overflow.length
    }
  })

  it("reclaims inline room when fewer controls are pinned", () => {
    // Same width, but no mic/stash/schedule pinned → more space for actions.
    const withPickers = planActionOverflow(ACTIONS, 320, 5)
    const withoutPickers = planActionOverflow(ACTIONS, 320, 2)
    expect(withoutPickers.overflow.length).toBeLessThan(withPickers.overflow.length)
  })
})

describe("planTriggerVisibility", () => {
  it("keeps every trigger before the first measurement (width 0)", () => {
    expect(planTriggerVisibility(0, 3)).toBe(3)
  })

  it("keeps every trigger at roomy and floored widths", () => {
    expect(planTriggerVisibility(800, 3)).toBe(3)
    // ~210px: "+" Aa Send (3 slots) + 3 triggers = 6 slots = 204px → all fit.
    expect(planTriggerVisibility(210, 3)).toBe(3)
  })

  it("drops triggers from the tail only when squeezed past the all-folded minimum", () => {
    // ~170px → 5 slots: 3 reserved (+ Aa Send) leaves room for 2 triggers.
    expect(planTriggerVisibility(170, 3)).toBe(2)
    // ~140px → 4 slots: room for 1 trigger.
    expect(planTriggerVisibility(140, 3)).toBe(1)
    // ~100px → 2 slots: nothing left for triggers, but never negative.
    expect(planTriggerVisibility(100, 3)).toBe(0)
    expect(planTriggerVisibility(40, 3)).toBe(0)
  })

  it("never reports more visible than exist", () => {
    expect(planTriggerVisibility(800, 1)).toBe(1)
    expect(planTriggerVisibility(800, 0)).toBe(0)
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

  it("should not list attach in the overflow menu when the host supplies no attach handler", async () => {
    // 170px folds every collapsible action into the "+" menu.
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(170)
    renderBar()
    await userEvent.click(screen.getByRole("button", { name: "More actions" }))
    expect(screen.queryByRole("menuitem", { name: "Attach files" })).not.toBeInTheDocument()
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

  it("keeps the row in source order by default", () => {
    expect(renderBar()).not.toHaveClass("flex-row-reverse")
  })

  it("mirrors the row so Send lands on the left", () => {
    expect(renderBar("left")).toHaveClass("flex-row-reverse")
  })

  it("aligns the format hint to the mirrored far edge", () => {
    // The hint span is `flex-1`, so it spans the free width; without an
    // alignment flip its text hugs Send instead of the opposite edge.
    renderBar("left")
    expect(screen.getByText("Select text to format")).toHaveClass("text-right")
  })

  it("leaves the format hint at the leading edge by default", () => {
    renderBar()
    expect(screen.getByText("Select text to format")).not.toHaveClass("text-right")
  })

  it("anchors the overflow menu to the edge the '+' trigger moved to", async () => {
    // 170px folds every collapsible action, so the "+" trigger renders.
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(170)
    renderBar("left")
    await userEvent.click(screen.getByRole("button", { name: "More actions" }))
    expect(screen.getByRole("menu")).toHaveAttribute("data-align", "end")
  })
})

describe("emoji action", () => {
  it("should draw its icon as the standard emoji image", () => {
    render(
      <EmojiProvider emojis={[]} workspaceId="ws_1">
        <TooltipProvider>
          <ComposerActionBar
            formatOpen={false}
            onToggleFormat={() => {}}
            onInsertEmoji={() => {}}
            onInsertMention={() => {}}
            onInsertCommand={() => {}}
            sendButton={<button type="button">Send</button>}
          />
        </TooltipProvider>
      </EmojiProvider>
    )
    const image = screen.getByRole("button", { name: "Emoji" }).querySelector("img")
    expect({ src: image?.getAttribute("src"), alt: image?.getAttribute("alt") }).toEqual({
      src: getEmojiArtUrl("ws_1", "😊"),
      alt: "😊",
    })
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

  it("should list opening to the side under expand once expand folds into the overflow menu", async () => {
    vi.spyOn(elementWidthModule, "useElementWidth").mockReturnValue(170)
    renderBar("/?panel=compose:stream_1")
    await userEvent.click(screen.getByRole("button", { name: "More actions" }))
    const items = screen.getAllByRole("menuitem").map((item) => item.textContent)
    expect(items.slice(items.indexOf("Expand editor"), items.indexOf("Expand editor") + 2)).toEqual([
      "Expand editor",
      "Open to the side",
    ])
  })
})
