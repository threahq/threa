import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD, type CodeBlockWrap } from "@threahq/types"
import { db } from "@/db"
import CodeBlock from "./code-block"
import { ensureHighlight } from "./highlighter"
import { MarkdownBlockProvider, hashMarkdownBlock, composeBlockCollapseKey } from "./markdown-block-context"
import * as preferencesModule from "@/contexts/preferences-context"
import * as lineMeasureModule from "./use-measured-line-count"

let currentPrefs: {
  codeBlockCollapseEnabled?: boolean
  codeBlockCollapseThreshold?: number
  codeBlockWrap?: CodeBlockWrap
  codeBlockWrapOverrides?: Record<string, CodeBlockWrap>
} | null = {
  codeBlockCollapseThreshold: DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD,
}

let measure: lineMeasureModule.MeasuredLines = { lineCount: 2, lineHeightPx: 20 }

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

function renderCodeBlock(code: string, messageId = "msg_test", language = "typescript") {
  return render(
    <MarkdownBlockProvider messageId={messageId}>
      <CodeBlock language={language}>{code}</CodeBlock>
    </MarkdownBlockProvider>
  )
}

function clampStyle(): string | undefined {
  const el = document.querySelector<HTMLElement>('[style*="max-height"]')
  return el?.style.maxHeight || undefined
}

describe("CodeBlock collapse behavior", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(preferencesModule, "usePreferences").mockImplementation(() => {
      const value = buildPreferencesContext()
      if (!value) throw new Error("no preferences")
      return value
    })
    vi.spyOn(preferencesModule, "usePreferencesOptional").mockImplementation(() => buildPreferencesContext())
    vi.spyOn(lineMeasureModule, "useMeasuredLineCount").mockImplementation(() => ({ ...measure, remeasure: () => {} }))

    currentPrefs = { codeBlockCollapseThreshold: DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD }
    measure = { lineCount: 2, lineHeightPx: 20 }
    await db.markdownBlockCollapse.clear()
  })

  afterEach(async () => {
    await db.markdownBlockCollapse.clear()
  })

  it("should render highlighted HTML on first render when the highlighter is warm", async () => {
    await ensureHighlight("const warm = 1", "typescript")

    renderCodeBlock("const x = 1")

    expect(document.querySelector("pre.shiki")?.textContent).toBe("const x = 1")
  })

  it("renders short code blocks (≤ threshold) with no collapse chrome", async () => {
    measure = { lineCount: 2, lineHeightPx: 20 }
    renderCodeBlock("const x = 1\nconst y = 2")

    expect(screen.queryByText(/click to expand/i)).not.toBeInTheDocument()
    expect(clampStyle()).toBeUndefined()
    await waitFor(() => expect(document.querySelector("pre")).toBeInTheDocument())
  })

  it("collapses long code blocks (> threshold) by default and clamps to threshold + half a line", async () => {
    measure = { lineCount: 25, lineHeightPx: 20 }
    const code = Array.from({ length: 25 }, (_, i) => `line ${i + 1}`).join("\n")
    renderCodeBlock(code)

    expect(screen.getByText(/25 lines, click to expand/i)).toBeInTheDocument()

    const expected = `${(DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD + 0.5) * 20}px`
    await waitFor(() => expect(clampStyle()).toBe(expected))

    const pre = document.querySelector("pre")
    expect(pre?.textContent).toContain("line 1")
    expect(pre?.textContent).toContain("line 25")
  })

  it("toggles collapsed → expanded on click and persists the choice to IDB", async () => {
    const user = userEvent.setup()
    measure = { lineCount: 20, lineHeightPx: 20 }
    const code = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n")
    const messageId = "msg_toggle_expand"
    renderCodeBlock(code, messageId)

    await user.click(screen.getByRole("button", { name: /expand 20 lines/i }))

    await waitFor(() => expect(clampStyle()).toBeUndefined())

    const key = composeBlockCollapseKey(messageId, "code", hashMarkdownBlock(code.trim(), "typescript"))
    const row = await db.markdownBlockCollapse.get(key)
    expect(row?.collapsed).toBe(false)
    expect(row?.kind).toBe("code")
  })

  it("always renders a copy button (not hover-gated) that copies the code", async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } })

    renderCodeBlock("const x = 1\nconst y = 2")

    const copyButton = screen.getByRole("button", { name: /copy code/i })
    expect(copyButton.className).not.toContain("opacity-0")

    await user.click(copyButton)
    expect(writeText).toHaveBeenCalledWith("const x = 1\nconst y = 2")

    await waitFor(() => expect(screen.getByRole("button", { name: /copied/i })).toBeInTheDocument())

    vi.unstubAllGlobals()
  })
})
