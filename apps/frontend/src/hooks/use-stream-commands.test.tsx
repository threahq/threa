import { describe, it, expect, beforeEach, vi } from "vitest"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import type { CommandInfo } from "@threahq/types"
import { commandsApi } from "@/api"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { useStreamCommands } from "./use-stream-commands"

const workspaceCommand = { name: "invite", description: "Invite someone" } as unknown as CommandInfo

let listForStream: ReturnType<typeof vi.spyOn>

function wrapper(queryClient: QueryClient) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
}

beforeEach(() => {
  listForStream = vi.spyOn(commandsApi, "listForStream").mockResolvedValue([])
  vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue({
    commands: [workspaceCommand],
  } as never)
})

describe("useStreamCommands", () => {
  it("never fetches for a draft stream id — the empty server list would replace the workspace palette", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useStreamCommands("ws_1", "draft_abc"), { wrapper: wrapper(queryClient) })

    await waitFor(() => expect(result.current).toEqual([workspaceCommand]))
    expect(listForStream).not.toHaveBeenCalled()
  })
})
