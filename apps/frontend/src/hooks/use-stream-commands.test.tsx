import { describe, it, expect, beforeEach, vi } from "vitest"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { renderHook, waitFor } from "@testing-library/react"
import type { CommandInfo } from "@threahq/types"
import { commandsApi } from "@/api"
import * as draftStoreModule from "@/stores/draft-store"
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
  vi.restoreAllMocks()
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

  it("offers a draft's agent starter commands with their suggestions beside the workspace commands", () => {
    const model = {
      name: "model",
      description: "Switch the model",
      kind: "bot-runtime",
      scope: "stream",
      args: [{ name: "model", required: true, suggestions: [{ value: "model-a", label: "Model A" }] }],
    } as CommandInfo
    vi.spyOn(workspaceStoreModule, "useWorkspaceMetadata").mockReturnValue({
      commands: [workspaceCommand],
      sessionStarters: [
        {
          botId: "bot_mine",
          runtimeKind: "t3code",
          lastSeenAt: new Date().toISOString(),
          modelSuggestions: [],
          commands: [model],
        },
      ],
    } as never)
    vi.spyOn(draftStoreModule, "useDraftScratchpadsFromStore").mockReturnValue([
      {
        id: "draft_abc",
        workspaceId: "ws_1",
        displayName: null,
        companionMode: "off",
        agentBotId: "bot_mine",
        createdAt: 1,
      },
    ])
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })

    const { result } = renderHook(() => useStreamCommands("ws_1", "draft_abc"), { wrapper: wrapper(queryClient) })

    expect(result.current).toEqual([workspaceCommand, model])
  })
})
