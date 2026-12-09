import { useState } from "react"
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { render, screen, act, fireEvent } from "@testing-library/react"
import type { DictationChunkRecord } from "@/hooks/use-voice-dictation"
import { DictationChunkInspector, HOVER_CLOSE_GRACE_MS } from "./dictation-chunk-inspector"

function makeChunks(overrides: Partial<DictationChunkRecord> = {}): Map<string, DictationChunkRecord> {
  return new Map([
    [
      "chunk-1",
      {
        raw: "helo wrld",
        polished: "Hello world",
        currentlyShowing: "polished" as const,
        locked: false,
        ...overrides,
      },
    ],
  ])
}

function appendChunkEl() {
  const chunkEl = document.createElement("span")
  chunkEl.dataset.chunkId = "chunk-1"
  chunkEl.textContent = "Hello world"
  document.body.appendChild(chunkEl)
  return chunkEl
}

function setup(chunks = makeChunks()) {
  const chunkEl = appendChunkEl()
  const onToggle = vi.fn()
  render(<DictationChunkInspector chunks={chunks} onToggle={onToggle} />)
  return { chunkEl, onToggle }
}

function ToggleHarness() {
  const [showing, setShowing] = useState<"polished" | "raw">("polished")
  return (
    <DictationChunkInspector
      chunks={makeChunks({ currentlyShowing: showing })}
      onToggle={() => setShowing((prev) => (prev === "polished" ? "raw" : "polished"))}
    />
  )
}

function hoverChunk(chunkEl: HTMLElement) {
  fireEvent.pointerOver(chunkEl, { pointerType: "mouse" })
}

describe("DictationChunkInspector hover lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    document.querySelectorAll("[data-chunk-id]").forEach((el) => el.remove())
  })

  it("opens on hover and shows both versions", () => {
    const { chunkEl } = setup()
    hoverChunk(chunkEl)

    const popover = screen.getByRole("dialog", { name: "Dictation polish comparison" })
    expect(popover).toHaveTextContent("Hello world")
    expect(popover).toHaveTextContent("helo wrld")
  })

  it("stays open while the cursor crosses the gap to the popover", () => {
    const { chunkEl } = setup()
    hoverChunk(chunkEl)

    fireEvent.pointerOut(chunkEl, { pointerType: "mouse", relatedTarget: document.body })

    const popover = screen.getByRole("dialog", { name: "Dictation polish comparison" })

    fireEvent.pointerOver(popover, { pointerType: "mouse" })
    act(() => {
      vi.advanceTimersByTime(HOVER_CLOSE_GRACE_MS * 2)
    })

    expect(screen.getByRole("dialog", { name: "Dictation polish comparison" })).toBeInTheDocument()
  })

  it("keeps the popover interactive: Switch stays clickable after crossing the gap", () => {
    const chunkEl = appendChunkEl()
    render(<ToggleHarness />)
    hoverChunk(chunkEl)
    fireEvent.pointerOut(chunkEl, { pointerType: "mouse", relatedTarget: document.body })

    const popover = screen.getByRole("dialog", { name: "Dictation polish comparison" })
    fireEvent.pointerOver(popover, { pointerType: "mouse" })
    fireEvent.click(screen.getByRole("button", { name: "Show original" }))

    expect(screen.getByRole("dialog", { name: "Dictation polish comparison" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Show polished" })).toBeInTheDocument()
  })
})
