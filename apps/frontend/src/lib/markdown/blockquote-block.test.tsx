import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD } from "@threahq/types"
import { db } from "@/db"
import { BlockquoteBlock } from "./blockquote-block"
import { MarkdownBlockProvider } from "./markdown-block-context"
import * as preferencesModule from "@/contexts/preferences-context"
import * as lineMeasureModule from "./use-measured-line-count"

// Stubbable preferences mock — each test can override via `currentPrefs`.
let currentPrefs: { blockquoteCollapseEnabled?: boolean; blockquoteCollapseThreshold?: number } | null = {
  blockquoteCollapseThreshold: DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD,
}

// JSDOM can't lay out text, so the rendered-height measurement is driven from
// a mutable the test controls (short vs long → chrome / no chrome).
let measure: lineMeasureModule.MeasuredLines = { lineCount: 1, lineHeightPx: 22 }

function buildPreferencesContext() {
  if (!currentPrefs) return null
  return {
    preferences: currentPrefs,
    resolvedTheme: "light",
    isLoading: false,
    updatePreference: vi.fn(),
    updateAccessibility: vi.fn(),
    updateKeyboardShortcut: vi.fn(),
    resetKeyboardShortcut: vi.fn(),
    resetAllKeyboardShortcuts: vi.fn(),
  } as unknown as ReturnType<typeof preferencesModule.usePreferences>
}

function renderBlockquote(children: React.ReactNode, messageId = "msg_quote") {
  return render(
    <MarkdownBlockProvider messageId={messageId}>
      <BlockquoteBlock>{children}</BlockquoteBlock>
    </MarkdownBlockProvider>
  )
}

/** Inline `max-height` clamp the collapsed body carries, if any. */
function clampStyle(): string | undefined {
  const el = document.querySelector<HTMLElement>('[style*="max-height"]')
  return el?.style.maxHeight || undefined
}

describe("BlockquoteBlock collapse behavior", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(preferencesModule, "usePreferences").mockImplementation(() => {
      const value = buildPreferencesContext()
      if (!value) throw new Error("no preferences")
      return value
    })
    vi.spyOn(preferencesModule, "usePreferencesOptional").mockImplementation(() => buildPreferencesContext())
    vi.spyOn(lineMeasureModule, "useMeasuredLineCount").mockImplementation(() => ({ ...measure, remeasure: () => {} }))
    currentPrefs = { blockquoteCollapseThreshold: DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD }
    measure = { lineCount: 1, lineHeightPx: 22 }
    await db.markdownBlockCollapse.clear()
  })

  afterEach(async () => {
    await db.markdownBlockCollapse.clear()
  })

  it("collapses long quotes by default and clamps to threshold + half a line", () => {
    currentPrefs = { blockquoteCollapseThreshold: 2 }
    measure = { lineCount: 3, lineHeightPx: 22 }
    renderBlockquote(
      <>
        <p>Paragraph one of the quote.</p>
        <p>Paragraph two continues the thought.</p>
        <p>Paragraph three ties it together.</p>
      </>
    )
    expect(screen.getByText(/3 lines, click to expand/i)).toBeInTheDocument()
    expect(clampStyle()).toBe(`${(2 + 0.5) * 22}px`)
  })

  it("expanding a collapsed quote drops the clamp; full content stays mounted", async () => {
    const user = userEvent.setup()
    currentPrefs = { blockquoteCollapseThreshold: 1 }
    measure = { lineCount: 3, lineHeightPx: 22 }
    renderBlockquote(
      <>
        <p>First paragraph.</p>
        <p>Second paragraph.</p>
        <p>Third paragraph stays mounted, clamped by CSS.</p>
      </>
    )

    // Full content is always in the DOM; collapse is a visual clamp.
    expect(screen.getByText("Third paragraph stays mounted, clamped by CSS.")).toBeInTheDocument()
    expect(clampStyle()).toBe(`${(1 + 0.5) * 22}px`)

    await user.click(screen.getByRole("button", { name: /expand 3 lines/i }))

    await waitFor(() => {
      expect(clampStyle()).toBeUndefined()
      expect(screen.getByRole("button", { name: /collapse block quote/i })).toHaveAttribute("aria-expanded", "true")
    })
  })

  it("persists a user's toggle choice keyed by message + kind + content hash", async () => {
    const user = userEvent.setup()
    currentPrefs = { blockquoteCollapseThreshold: 1 }
    measure = { lineCount: 2, lineHeightPx: 22 }
    const messageId = "msg_persist_quote"
    renderBlockquote(
      <>
        <p>A quote that is long enough to be collapsed.</p>
        <p>With a second line for good measure.</p>
      </>,
      messageId
    )

    await user.click(screen.getByRole("button", { name: /expand/i }))

    await waitFor(async () => {
      const rows = await db.markdownBlockCollapse.where("messageId").equals(messageId).toArray()
      expect(rows).toHaveLength(1)
      expect(rows[0].kind).toBe("blockquote")
      expect(rows[0].collapsed).toBe(false)
    })
  })

  it("only the outermost blockquote folds when blockquotes are nested", () => {
    // Outer is long enough to be collapsible, so it provides the
    // inside-collapsible context that suppresses the inner block's chrome.
    currentPrefs = { blockquoteCollapseThreshold: 6 }
    measure = { lineCount: 25, lineHeightPx: 22 }
    render(
      <MarkdownBlockProvider messageId="msg_nested">
        <BlockquoteBlock>
          <p>Outer quote line.</p>
          <BlockquoteBlock>
            <p>Inner quote line.</p>
          </BlockquoteBlock>
        </BlockquoteBlock>
      </MarkdownBlockProvider>
    )

    // Exactly one fold toggle exists — the outer one (collapsed by default).
    const buttons = screen.getAllByRole("button")
    expect(buttons).toHaveLength(1)
    expect(buttons[0]).toHaveAccessibleName(/expand 25 lines/i)
    // Both bodies stay mounted (the outer is clamped, not sliced).
    expect(screen.getByText("Outer quote line.")).toBeInTheDocument()
    expect(screen.getByText("Inner quote line.")).toBeInTheDocument()
  })
})
