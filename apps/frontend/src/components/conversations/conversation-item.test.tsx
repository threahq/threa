import { afterEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ConversationWithStaleness, Message } from "@threahq/types"
import { TooltipProvider } from "@/components/ui/tooltip"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import { ConversationItem } from "./conversation-item"

const NOW = "2026-06-22T12:00:00.000Z"

const conversation = {
  id: "conv_1",
  streamId: "stream_channel",
  workspaceId: "ws_1",
  messageIds: ["msg_reply"],
  participantIds: ["usr_1"],
  secondaryMessageIds: [],
  topicSummary: "Release checklist",
  summary: null,
  completenessScore: 3,
  confidence: 0.8,
  status: "active",
  parentConversationId: null,
  lastActivityAt: NOW,
  createdAt: NOW,
  updatedAt: NOW,
  temporalStaleness: 0,
  effectiveCompleteness: 3,
} as ConversationWithStaleness

const threadReply = {
  id: "msg_reply",
  streamId: "stream_thread",
  authorId: "usr_1",
  authorType: "user",
  contentMarkdown: "Reply inside the thread.",
  createdAt: NOW,
} as Message

afterEach(() => vi.restoreAllMocks())

describe("ConversationItem", () => {
  it("should link a thread message to its own thread stream when the conversation is rooted in a channel", async () => {
    const openAtMessage = vi.fn()
    vi.spyOn(contextsModule, "usePanel").mockReturnValue({
      openPanel: vi.fn(),
      getPanelUrl: (panelId: string) => `?panel=${panelId}`,
      openAtMessage,
    } as unknown as ReturnType<typeof contextsModule.usePanel>)
    vi.spyOn(contextsModule, "useConversationService").mockReturnValue({
      getMessages: async () => [threadReply],
    } as unknown as ReturnType<typeof contextsModule.useConversationService>)
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { timezone: "UTC", locale: "en-US" },
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: () => "Ada",
    } as unknown as ReturnType<typeof hooksModule.useActors>)

    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <MemoryRouter>
            <ConversationItem workspaceId="ws_1" conversation={conversation} isExpanded onToggle={vi.fn()} />
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    )
    const link = await screen.findByRole("link", { name: /Reply inside the thread/ })
    await userEvent.click(link)

    expect({ href: link.getAttribute("href"), opened: openAtMessage.mock.calls }).toEqual({
      href: "/w/ws_1/s/stream_thread?m=msg_reply",
      opened: [["stream_thread", "msg_reply", false]],
    })
  })
})
