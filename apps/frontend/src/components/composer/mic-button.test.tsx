import { createRef } from "react"
import { describe, it, expect, vi, afterEach } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { toast } from "sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import * as voiceDictation from "@/hooks/use-voice-dictation"
import { MicButton, type MicButtonHandle } from "./mic-button"

describe("MicButton", () => {
  it("renders disabled when the browser can't capture audio", () => {
    render(
      <TooltipProvider>
        <MicButton workspaceId="ws_1" onInsertText={vi.fn()} />
      </TooltipProvider>
    )

    const button = screen.getByRole("button", { name: "Dictate a message" })
    expect(button).toBeDisabled()
  })
})

describe("MicButton state surfaces", () => {
  afterEach(() => vi.restoreAllMocks())

  function mockDictation(overrides: Partial<ReturnType<typeof voiceDictation.useVoiceDictation>>) {
    vi.spyOn(voiceDictation, "useVoiceDictation").mockReturnValue({
      state: "idle",
      supported: true,
      unsupportedReason: null,
      error: null,
      interimText: "",
      level: 0,
      elapsedMs: 0,
      maxDurationMs: null,
      chunks: new Map(),
      hasUnlockedChunks: false,
      showOriginal: false,
      setShowOriginal: vi.fn(),
      noAudioWarning: null,
      dismissNoAudioWarning: vi.fn(),
      dismissError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      prepareSendAsIs: vi.fn(),
      abort: vi.fn(),
      ...overrides,
    })
  }

  function renderButton() {
    render(
      <TooltipProvider>
        <MicButton workspaceId="ws_1" onInsertText={vi.fn()} />
      </TooltipProvider>
    )
  }

  it("surfaces the error inline (not just a hover tooltip) with a retry affordance", () => {
    mockDictation({ state: "error", error: "Dictation connection lost" })
    renderButton()

    expect(screen.getByRole("status")).toHaveTextContent("Dictation connection lost")
    expect(screen.getByRole("button", { name: "Retry dictation" })).toBeEnabled()
  })

  it("lets the user tap the inline error away instead of waiting it out", async () => {
    const dismissError = vi.fn()
    mockDictation({ state: "error", error: "Dictation connection lost", dismissError })
    const user = userEvent.setup()
    renderButton()

    await user.click(screen.getByRole("button", { name: "Dismiss dictation error" }))
    expect(dismissError).toHaveBeenCalledOnce()
  })

  it("offers a polish toggle once a chunk lands and reads as 'Showing polished' by default", () => {
    mockDictation({ state: "recording", hasUnlockedChunks: true, showOriginal: false })
    renderButton()

    const toggle = screen.getByRole("button", { name: "Switch to original transcript" })
    expect(toggle).toHaveTextContent("Showing polished")
  })

  it("flips to original when the toggle is clicked", async () => {
    const setShowOriginal = vi.fn()
    mockDictation({ state: "recording", hasUnlockedChunks: true, showOriginal: false, setShowOriginal })
    const user = userEvent.setup()
    renderButton()

    await user.click(screen.getByRole("button", { name: "Switch to original transcript" }))
    expect(setShowOriginal).toHaveBeenCalledWith(true)
  })
})

describe("MicButton when dictation is blocked", () => {
  afterEach(() => vi.restoreAllMocks())

  it("should say why instead of recording when tapped in a chat that blocks dictation", async () => {
    const start = vi.fn()
    vi.spyOn(voiceDictation, "useVoiceDictation").mockReturnValue({
      state: "idle",
      supported: true,
      unsupportedReason: null,
      error: null,
      interimText: "",
      level: 0,
      elapsedMs: 0,
      maxDurationMs: null,
      chunks: new Map(),
      hasUnlockedChunks: false,
      showOriginal: false,
      setShowOriginal: vi.fn(),
      noAudioWarning: null,
      dismissNoAudioWarning: vi.fn(),
      dismissError: vi.fn(),
      start,
      stop: vi.fn(),
      prepareSendAsIs: vi.fn(),
      abort: vi.fn(),
    })
    const info = vi.spyOn(toast, "info").mockImplementation(() => "toast-id")
    const user = userEvent.setup()
    render(
      <TooltipProvider>
        <MicButton workspaceId="ws_1" onInsertText={vi.fn()} blockedReason="Dictation is off here." />
      </TooltipProvider>
    )

    await user.click(screen.getByRole("button", { name: "Dictation is off" }))

    expect({ started: start.mock.calls.length, told: info.mock.calls }).toEqual({
      started: 0,
      told: [["Dictation is off here."]],
    })
  })
})

describe("MicButton imperative handle", () => {
  afterEach(() => vi.restoreAllMocks())

  it("exposes prepareSendAsIs through the forwarded ref so the composer can end a take on send", () => {
    const prepareSendAsIs = vi.fn()
    vi.spyOn(voiceDictation, "useVoiceDictation").mockReturnValue({
      state: "recording",
      supported: true,
      unsupportedReason: null,
      error: null,
      interimText: "",
      level: 0,
      elapsedMs: 0,
      maxDurationMs: null,
      chunks: new Map(),
      hasUnlockedChunks: false,
      showOriginal: false,
      setShowOriginal: vi.fn(),
      noAudioWarning: null,
      dismissNoAudioWarning: vi.fn(),
      dismissError: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      prepareSendAsIs,
      abort: vi.fn(),
    })

    const ref = createRef<MicButtonHandle>()
    render(
      <TooltipProvider>
        <MicButton ref={ref} workspaceId="ws_1" onInsertText={vi.fn()} />
      </TooltipProvider>
    )

    ref.current?.prepareSendAsIs()
    expect(prepareSendAsIs).toHaveBeenCalledOnce()
  })
})
