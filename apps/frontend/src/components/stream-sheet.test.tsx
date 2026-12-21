import type { ReactNode } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { Search, SettingsIcon } from "@/components/icons"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { CompanionModes, StreamTypes } from "@threahq/types"
import { render, screen, spyOnExport, userEvent } from "@/test"
import { StreamSheet, type StreamSheetQuickAction } from "./stream-sheet"
import type { SidebarActionItem } from "@/components/layout/sidebar/sidebar-actions"
import type { VirtualStream } from "@/hooks/use-stream-or-draft"
import * as drawerModule from "@/components/ui/drawer"
import * as hooksModule from "@/hooks"
import * as useStreamsModule from "@/hooks/use-streams"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as activeBotPresenceModule from "@/hooks/use-active-bot-presence"
import * as sessionCommandPickersModule from "@/components/stream-settings/use-session-command-pickers"
import * as streamSettingsModule from "@/components/stream-settings/use-stream-settings"

function makeStream(overrides: Partial<VirtualStream> = {}): VirtualStream {
  return {
    id: "stream_1",
    workspaceId: "ws_1",
    type: StreamTypes.SCRATCHPAD,
    slug: null,
    displayName: "Big plans",
    companionMode: CompanionModes.ON,
    isDraft: false,
    parentStreamId: null,
    parentAnchorId: null,
    rootStreamId: null,
    archivedAt: null,
    ...overrides,
  } as VirtualStream
}

const updateCompanionMode = vi.fn()
const openStreamSettings = vi.fn()

function arrange({
  stream = makeStream(),
  actions = [],
  quickActions = [],
  onOpenChange = vi.fn(),
}: {
  stream?: VirtualStream
  actions?: SidebarActionItem[]
  quickActions?: StreamSheetQuickAction[]
  onOpenChange?: (open: boolean) => void
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <StreamSheet
        open
        onOpenChange={onOpenChange}
        workspaceId="ws_1"
        streamId={stream.id}
        stream={stream}
        streamName={stream.displayName ?? "Stream"}
        quickActions={quickActions}
        actions={actions}
      />
    </QueryClientProvider>
  )
  return { onOpenChange }
}

describe("StreamSheet", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    updateCompanionMode.mockReset()
    openStreamSettings.mockReset()
    vi.spyOn(streamSettingsModule, "useStreamSettings").mockReturnValue({ openStreamSettings })

    spyOnExport(drawerModule, "Drawer").mockReturnValue((({
      open,
      children,
    }: {
      open: boolean
      children: ReactNode
    }) => (
      <div data-state={open ? "open" : "closed"}>{open ? children : null}</div>
    )) as unknown as typeof drawerModule.Drawer)
    spyOnExport(drawerModule, "DrawerContent").mockReturnValue((({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    )) as unknown as typeof drawerModule.DrawerContent)
    spyOnExport(drawerModule, "DrawerTitle").mockReturnValue((({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    )) as unknown as typeof drawerModule.DrawerTitle)
    spyOnExport(drawerModule, "DrawerDescription").mockReturnValue((({ children }: { children: ReactNode }) => (
      <div>{children}</div>
    )) as unknown as typeof drawerModule.DrawerDescription)

    vi.spyOn(hooksModule, "useResourceLabelAssignments").mockReturnValue({ labels: [] } as unknown as ReturnType<
      typeof hooksModule.useResourceLabelAssignments
    >)
    vi.spyOn(useStreamsModule, "useUpdateCompanionMode").mockReturnValue({
      mutateAsync: updateCompanionMode,
      isPending: false,
    } as unknown as ReturnType<typeof useStreamsModule.useUpdateCompanionMode>)
    vi.spyOn(useStreamsModule, "useUpdateToolPolicy").mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    } as unknown as ReturnType<typeof useStreamsModule.useUpdateToolPolicy>)
    vi.spyOn(useStreamsModule, "useStreamBootstrap").mockReturnValue({ data: undefined } as unknown as ReturnType<
      typeof useStreamsModule.useStreamBootstrap
    >)
    vi.spyOn(useWorkspacesModule, "useCurrentWorkspaceUser").mockReturnValue({ id: "usr_1" } as unknown as ReturnType<
      typeof useWorkspacesModule.useCurrentWorkspaceUser
    >)
    vi.spyOn(useStreamsModule, "useSetScratchpadAgent").mockReturnValue({
      mutateAsync: vi.fn(),
      isPending: false,
    } as unknown as ReturnType<typeof useStreamsModule.useSetScratchpadAgent>)
    vi.spyOn(activeBotPresenceModule, "useEligibleAgentBots").mockReturnValue([])
    vi.spyOn(sessionCommandPickersModule, "useSessionCommandPickers").mockReturnValue({})
  })

  it("lists a scratchpad's agent settings as rows that open the companion settings", async () => {
    const { onOpenChange } = arrange()

    expect(screen.getByText("Big plans")).toBeInTheDocument()
    expect(screen.getByText("Scratchpad")).toBeInTheDocument()
    expect(screen.queryByRole("radio")).toBeNull()
    expect(screen.getByRole("button", { name: "Agent" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: /^Tool access/ })).toBeInTheDocument()

    await userEvent.click(screen.getByRole("button", { name: "Agent replies, On" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(openStreamSettings).toHaveBeenCalledWith("stream_1", "companion", "stream-replies")
    expect(updateCompanionMode).not.toHaveBeenCalled()
  })

  it("locks the model picker for a member who does not own the scratchpad's bot", () => {
    vi.spyOn(useWorkspacesModule, "useCurrentWorkspaceUser").mockReturnValue({
      id: "usr_other",
    } as unknown as ReturnType<typeof useWorkspacesModule.useCurrentWorkspaceUser>)
    vi.spyOn(sessionCommandPickersModule, "useSessionCommandPickers").mockReturnValue({
      model: {
        suggestions: [
          { value: "sonnet", label: "Sonnet" },
          { value: "opus", label: "Opus" },
        ],
        value: "sonnet",
        onPick: vi.fn(),
      },
    } as unknown as ReturnType<typeof sessionCommandPickersModule.useSessionCommandPickers>)

    arrange({ stream: makeStream({ agentBotId: "bot_1", createdBy: "usr_1" } as Partial<VirtualStream>) })

    expect(screen.getByRole("combobox")).toBeDisabled()
  })

  it("closes the sheet and runs a quick action", async () => {
    const onSelect = vi.fn()
    const { onOpenChange } = arrange({
      stream: makeStream({ type: StreamTypes.CHANNEL }),
      quickActions: [{ id: "search", label: "Search", ariaLabel: "Search in conversation", icon: Search, onSelect }],
    })

    expect(screen.queryByRole("button", { name: /^Agent replies/ })).toBeNull()
    await userEvent.click(screen.getByRole("button", { name: "Search in conversation" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSelect).toHaveBeenCalled()
  })

  it("closes the sheet and runs the selected action", async () => {
    const onSelect = vi.fn()
    const { onOpenChange } = arrange({
      actions: [{ id: "stream-settings", label: "Settings", icon: SettingsIcon, onSelect }],
    })

    await userEvent.click(screen.getByRole("button", { name: "Settings" }))
    expect(onOpenChange).toHaveBeenCalledWith(false)
    expect(onSelect).toHaveBeenCalled()
  })
})
