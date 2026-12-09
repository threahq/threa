import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import * as streamStore from "@/stores/stream-store"
import * as e2eSession from "@/stores/e2e-session-store"
import * as workspaces from "@/hooks/use-workspaces"
import { clearStreamNameCache, primeStreamName, streamNameCacheKey } from "@/lib/crypto/stream-name-cache"
import { useConversationTitle, useConversationTitleDetails } from "./use-conversation-title"

const workspaceId = "workspace_1"
const stream = {
  id: "stream_1",
  workspaceId,
  type: "scratchpad" as const,
  displayName: "Legacy plaintext",
  e2eEnabled: true,
  sealedNameCiphertext: "ciphertext_1",
}

function sessionWith(status: e2eSession.E2eSessionStatus): e2eSession.E2eSessionState {
  return {
    status,
    keyId: "ek_owner",
    publicKey: new Uint8Array(),
    privateKey: status === "unlocked" ? ({} as CryptoKey) : null,
    deviceTrusted: false,
    error: null,
  }
}

afterEach(() => {
  clearStreamNameCache()
  vi.restoreAllMocks()
})

describe("useConversationTitle", () => {
  it("is null while an E2E title is locked, then synchronously reads the decrypted cache", () => {
    vi.spyOn(streamStore, "useStreamFromStore").mockReturnValue(stream as never)
    const key = streamNameCacheKey(workspaceId, stream.id, stream.sealedNameCiphertext)
    const reader = renderHook(() =>
      useConversationTitle(workspaceId, { streamId: stream.id, topicSummary: "Persisted topic" })
    )

    expect(reader.result.current).toBeNull()
    act(() => primeStreamName(key, "Decrypted title"))
    expect(reader.result.current).toBe("Decrypted title")
    reader.unmount()
  })

  it.each([
    ["locked", false],
    ["unlocked", true],
  ] as const)("reports the sealed title pending only while it can still resolve (%s session)", (status, pending) => {
    vi.spyOn(streamStore, "useStreamFromStore").mockReturnValue(stream as never)
    vi.spyOn(workspaces, "useWorkspaceUserId").mockReturnValue("user_1")
    vi.spyOn(e2eSession, "useE2eSession").mockReturnValue(sessionWith(status))

    const { result } = renderHook(() =>
      useConversationTitleDetails(workspaceId, { streamId: stream.id, topicSummary: null })
    )

    expect(result.current).toEqual({ title: null, isE2e: true, pending })
  })
})
