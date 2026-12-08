import type { ReactNode } from "react"
import { describe, it, expect, vi, afterEach } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { PersonaConfigResponse, PersonaListItem } from "@threahq/types"
import { personasApi } from "@/api"
import { personaKeys, useUploadPersonaAvatar } from "./use-personas"

describe("useUploadPersonaAvatar", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("should advance the persona's updatedAt token when a custom avatar is uploaded", async () => {
    const queryClient = new QueryClient()
    queryClient.setQueryData(personaKeys.config("ws_1", "persona_1"), {
      overrideUpdatedAt: "2026-12-01T10:00:00.000Z",
      resolved: { avatarUrl: null },
    } as unknown as PersonaConfigResponse)
    const persona = { id: "persona_1", avatarUrl: "https://example.test/avatar.png" } as unknown as PersonaListItem
    vi.spyOn(personasApi, "uploadAvatar").mockResolvedValue({ persona, updatedAt: "2026-12-01T10:05:00.000Z" })
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useUploadPersonaAvatar("ws_1", "persona_1"), { wrapper })

    await act(() => result.current.mutateAsync(new File(["x"], "avatar.png", { type: "image/png" })))

    expect(queryClient.getQueryData(personaKeys.config("ws_1", "persona_1"))).toEqual({
      overrideUpdatedAt: "2026-12-01T10:05:00.000Z",
      resolved: { avatarUrl: "https://example.test/avatar.png" },
    })
  })
})
