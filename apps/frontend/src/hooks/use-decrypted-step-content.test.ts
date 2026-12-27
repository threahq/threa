import { describe, it, expect, vi, beforeEach } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import type { AgentSessionStep } from "@threahq/types"
import * as e2eSessionModule from "@/stores/e2e-session-store"
import * as decryptCacheModule from "@/lib/crypto/decrypt-cache"
import * as streamStoreModule from "@/stores/stream-store"
import { useDecryptedStepContent } from "./use-decrypted-step-content"

const WORKSPACE_ID = "ws_1"
const STREAM_ID = "stream_1"
const USER_ID = "member_1"
const PERSONA_ID = "persona_ariadne"

function mockStreamRow(row: { rootStreamId: string | null } | undefined): void {
  vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue(
    row as unknown as ReturnType<typeof streamStoreModule.useStreamFromStore>
  )
}

function unlockedSession(): void {
  vi.spyOn(e2eSessionModule, "useE2eSession").mockReturnValue({
    status: "unlocked",
    privateKey: {} as CryptoKey,
    keyId: "key_1",
  } as unknown as ReturnType<typeof e2eSessionModule.useE2eSession>)
}

function makeStep(overrides: Partial<AgentSessionStep>): AgentSessionStep {
  return {
    id: "step_1",
    sessionId: "session_1",
    stepNumber: 1,
    stepType: "thinking",
    startedAt: new Date().toISOString(),
    completedAt: new Date().toISOString(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
})

describe("useDecryptedStepContent", () => {
  it("returns locked for a sealed step while the session is locked", () => {
    vi.spyOn(e2eSessionModule, "useE2eSession").mockReturnValue({
      status: "locked",
    } as unknown as ReturnType<typeof e2eSessionModule.useE2eSession>)

    const { result } = renderHook(() =>
      useDecryptedStepContent(
        makeStep({ contentCiphertext: "abc", contentEnvelope: { v: 2 } }),
        WORKSPACE_ID,
        STREAM_ID,
        USER_ID,
        PERSONA_ID
      )
    )

    expect(result.current).toEqual({ status: "locked", content: undefined })
  })

  it("surfaces the payload's sealed sources as renderable TraceSources (E2EE-14)", () => {
    unlockedSession()
    vi.spyOn(decryptCacheModule, "getCachedDecryption").mockReturnValue({
      status: "decrypted",
      value: {
        contentMarkdown: "tides",
        contentJson: { type: "doc" } as never,
        sources: [
          { type: "web", title: "Tide Atlas", url: "https://tides.example/atlas", snippet: "the moon" },
          { title: "Unlabeled", url: "not-a-url" },
        ],
      },
    })

    const { result } = renderHook(() =>
      useDecryptedStepContent(
        makeStep({ contentCiphertext: "abc", contentEnvelope: { v: 2, keyGeneration: 0, iv: "x", aad: "y" } }),
        WORKSPACE_ID,
        STREAM_ID,
        USER_ID,
        PERSONA_ID
      )
    )

    expect(result.current).toEqual({
      status: "decrypted",
      content: "tides",
      sources: [
        {
          type: "web",
          title: "Tide Atlas",
          url: "https://tides.example/atlas",
          domain: "tides.example",
          snippet: "the moon",
        },
        { type: "web", title: "Unlabeled", url: "not-a-url" },
      ],
    })
  })

  it("resolves a thread step's key against the root once the row hydrates", async () => {
    unlockedSession()
    mockStreamRow({ rootStreamId: "stream_root" })
    vi.spyOn(decryptCacheModule, "getCachedDecryption").mockReturnValue(undefined)
    const requestSpy = vi.spyOn(decryptCacheModule, "requestDecryption").mockResolvedValue(undefined as never)

    renderHook(() =>
      useDecryptedStepContent(
        makeStep({ contentCiphertext: "abc", contentEnvelope: { v: 2, keyGeneration: 1, iv: "x", aad: "y" } }),
        WORKSPACE_ID,
        STREAM_ID,
        USER_ID,
        PERSONA_ID
      )
    )

    await waitFor(() => expect(requestSpy).toHaveBeenCalledTimes(1))
    const [, payload, opts] = requestSpy.mock.calls[0]!
    expect(opts.streamId).toBe(STREAM_ID)
    expect(opts.rootStreamId).toBe("stream_root")
    expect(payload.sealedFor).toEqual({ messageIds: ["step_1"], senderId: PERSONA_ID })
  })

  it("should wait for the session's persona before opening a sealed step", () => {
    unlockedSession()
    mockStreamRow({ rootStreamId: null })
    vi.spyOn(decryptCacheModule, "getCachedDecryption").mockReturnValue(undefined)
    const requestSpy = vi.spyOn(decryptCacheModule, "requestDecryption").mockResolvedValue(undefined as never)

    const { result } = renderHook(() =>
      useDecryptedStepContent(
        makeStep({ contentCiphertext: "abc", contentEnvelope: { v: 2, keyGeneration: 0, iv: "x", aad: "y" } }),
        WORKSPACE_ID,
        STREAM_ID,
        USER_ID,
        null
      )
    )

    expect(result.current).toEqual({ status: "pending", content: undefined })
    expect(requestSpy).not.toHaveBeenCalled()
  })
})
