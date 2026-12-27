import { beforeEach, describe, expect, it, vi } from "vitest"
import { screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { DictationSettings } from "./dictation-settings"
import type { VoicePolishLevel, VoicePolishModelId } from "@threahq/types"
import * as contextsModule from "@/contexts"
import { renderWorkspaceSettings } from "@/components/workspace-settings/test-harness"

const updatePreferenceMock = vi.fn().mockResolvedValue(undefined)

let mockPreferences: {
  voiceTranscriptionModel: string | null
  voicePolishLevel: VoicePolishLevel
  voicePolishModel: VoicePolishModelId | null
  voiceSteeringWords: string[]
}

function mockUsePreferences(preferences: unknown) {
  vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
    preferences,
    updatePreference: updatePreferenceMock,
    isLoading: false,
  } as unknown as ReturnType<typeof contextsModule.usePreferences>)
}

function mount() {
  renderWorkspaceSettings(<DictationSettings />, { permissions: null, route: "/?settings=voice" })
}

describe("DictationSettings", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    mockPreferences = {
      voiceTranscriptionModel: null,
      voicePolishLevel: "opinionated",
      voicePolishModel: null,
      voiceSteeringWords: [],
    }
    updatePreferenceMock.mockClear()
    mockUsePreferences(mockPreferences)
  })

  it("saves the chosen voice transcription model", async () => {
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole("combobox", { name: "Transcription model" }))
    await user.click(await screen.findByRole("option", { name: /Deepgram Nova-3/i }))

    expect(updatePreferenceMock).toHaveBeenCalledWith("voiceTranscriptionModel", "deepgram/nova-3")
  })

  it("clears the voice transcription override when Automatic is picked", async () => {
    mockPreferences.voiceTranscriptionModel = "deepgram/nova-3"
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole("combobox", { name: "Transcription model" }))
    await user.click(await screen.findByRole("option", { name: "Automatic" }))

    expect(updatePreferenceMock).toHaveBeenCalledWith("voiceTranscriptionModel", null)
  })

  it("should save the chosen cleanup model, and clear it when Automatic is picked", async () => {
    const user = userEvent.setup()
    mockPreferences.voicePolishModel = "openai/gpt-6-luna"
    mount()

    await user.click(screen.getByRole("combobox", { name: "Cleanup model" }))
    await user.click(await screen.findByRole("option", { name: "Claude Haiku 5.5" }))
    await user.click(screen.getByRole("combobox", { name: "Cleanup model" }))
    await user.click(await screen.findByRole("option", { name: "Automatic" }))

    expect(updatePreferenceMock.mock.calls).toEqual([
      ["voicePolishModel", "anthropic/claude-haiku-5.5"],
      ["voicePolishModel", null],
    ])
  })

  it("saves the chosen polish level", async () => {
    const user = userEvent.setup()
    mount()

    await user.click(screen.getByRole("radio", { name: /^Light$/i }))
    expect(updatePreferenceMock).toHaveBeenCalledWith("voicePolishLevel", "minor")
  })

  it("adds a typed steering word on Enter", async () => {
    const user = userEvent.setup()
    mount()

    await user.type(screen.getByLabelText("Add a dictation steering word"), "Langfuse{Enter}")

    expect(updatePreferenceMock).toHaveBeenCalledWith("voiceSteeringWords", ["Langfuse"])
  })

  it("disables the steering-word input until preferences have loaded (no clobber from an empty baseline)", () => {
    mockUsePreferences(null)
    mount()

    expect(screen.getByLabelText("Add a dictation steering word")).toBeDisabled()
  })
})
