import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { toast } from "sonner"
import type {
  ActiveAgentSession,
  StreamEvent,
  SubagentCreatedEventPayload,
  SubagentStatus,
  SubagentSummary,
} from "@threahq/types"
import * as hooksModule from "@/hooks"
import { seedAgentActivity, resetAgentActivityStore } from "@/stores/agent-activity-store"
import { PanelProvider } from "@/contexts"
import { TooltipProvider } from "@/components/ui/tooltip"
import { subagentsApi } from "@/api"
import { SubagentEvent } from "./subagent-event"

const WS = "ws_1"
const THREAD = "stream_subagent_thread"
const CREATED_AT = "2026-09-01T10:00:00.000Z"
const PATCH_AT = "2026-09-01T10:12:00.000Z"

const CREATED_PAYLOAD: SubagentCreatedEventPayload = {
  subagentId: "subagent_1",
  title: "Second opinion: outbox retry semantics",
  model: "openrouter:anthropic/claude-opus-5",
  personaId: "persona_ariadne",
  threadStreamId: THREAD,
  createdBy: "usr_kris",
  sourceConversationId: "conv_1",
}

function createdEvent(overrides: Partial<SubagentCreatedEventPayload> & { replyCount?: number } = {}): StreamEvent {
  return {
    id: "event_card",
    streamId: "stream_1",
    sequence: "20",
    broadcastSequence: "12",
    eventType: "subagent:created",
    actorId: "persona_ariadne",
    actorType: "persona",
    createdAt: CREATED_AT,
    payload: { ...CREATED_PAYLOAD, ...overrides },
  }
}

function statusPatch(status: SubagentStatus, payload: Record<string, unknown> = {}): StreamEvent {
  return {
    id: `event_patch_${status}`,
    streamId: "stream_1",
    sequence: "21",
    eventType: "subagent:status_changed",
    actorId: "usr_kris",
    actorType: "user",
    createdAt: PATCH_AT,
    payload: { subagentId: CREATED_PAYLOAD.subagentId, status, ...payload },
  }
}

const LIVE_SESSION: ActiveAgentSession = {
  sessionId: "sess_1",
  streamId: THREAD,
  rootStreamId: "stream_1",
  parentAnchorId: "event_card",
  personaName: "Ariadne",
  startedAt: CREATED_AT,
  currentStepType: "workspace_search",
  stepCount: 2,
  messageCount: 0,
  substep: "reading apps/backend/src/lib/outbox/repository.ts…",
}

function renderCard(props: {
  event?: StreamEvent
  patch?: StreamEvent
  runFallback?: SubagentSummary
  activity?: ActiveAgentSession
  isThreadParent?: boolean
}) {
  seedAgentActivity(WS, props.activity ? [props.activity] : [])
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[`/w/${WS}/s/stream_1`]}>
          <PanelProvider>
            <SubagentEvent
              event={props.event ?? createdEvent()}
              workspaceId={WS}
              statusPatch={props.patch}
              runFallback={props.runFallback}
              isThreadParent={props.isThreadParent}
            />
          </PanelProvider>
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  )
}

;/^(flex|items-|justify-|gap-|p-|px-|py-|h-\d|w-\d|size-|min-w-|mt-|rounded|border$|shrink|truncate|font-|text-\[)/

beforeEach(() => {
  vi.restoreAllMocks()
  resetAgentActivityStore()
  vi.spyOn(hooksModule, "useActors").mockReturnValue({
    // Per-id resolution: the card matches a live session's personaName against
    // the run persona's resolved name before claiming the spinner.
    getActorName: (id: string | null) => (id === CREATED_PAYLOAD.personaId ? "Ariadne" : "Kristoffer"),
  } as unknown as ReturnType<typeof hooksModule.useActors>)
  vi.spyOn(hooksModule, "useTouchCapable").mockReturnValue(false)
  vi.spyOn(hooksModule, "useInputMode").mockReturnValue("mouse")
})

describe("SubagentEvent states", () => {
  it("shows the live substep and a spinner from a store-seeded session, with no socket event", () => {
    const { container } = renderCard({ activity: LIVE_SESSION })

    expect(screen.getByText(CREATED_PAYLOAD.title)).toBeInTheDocument()
    expect(screen.getByText("Working")).toBeInTheDocument()
    expect(screen.getByText(/Claude Opus 5 · reading apps\/backend/)).toBeInTheDocument()
    expect(container.querySelector(".animate-spin")).not.toBeNull()
  })

  it("does not spin for another persona's session in the thread", () => {
    const { container } = renderCard({ activity: { ...LIVE_SESSION, personaName: "Sage" } })

    expect(container.querySelector(".animate-spin")).toBeNull()
    expect(screen.getByText(/starting…/)).toBeInTheDocument()
  })

  it("waits for the reader once the subagent spoke last and no session is live", () => {
    const { container } = renderCard({
      patch: statusPatch("active", { lastAgentMessageAt: PATCH_AT }),
      event: createdEvent({ replyCount: 2 }),
    })

    expect(screen.getByText("Waiting for you")).toBeInTheDocument()
    expect(screen.getByText(/Claude Opus 5 asked a question/)).toBeInTheDocument()
    expect(screen.getByText(/2 replies/)).toBeInTheDocument()
    // Gold is reserved for this state, and nothing moves.
    expect(container.querySelector('[data-testid="subagent-tile"]')?.className).toContain("text-primary")
    expect(container.querySelector(".animate-spin")).toBeNull()
  })

  it("reads the authoritative run when no patch is in reach", () => {
    // A deep link into a finished thread: the parent stream is not cached, so
    // without the run row the card would spin "Working" forever.
    renderCard({
      isThreadParent: true,
      runFallback: {
        id: CREATED_PAYLOAD.subagentId,
        parentStreamId: "stream_1",
        threadStreamId: THREAD,
        cardEventId: "event_card",
        personaId: CREATED_PAYLOAD.personaId,
        model: CREATED_PAYLOAD.model,
        title: CREATED_PAYLOAD.title,
        status: "completed",
        statusNote: null,
        resultMessageId: "msg_result",
        createdAt: CREATED_AT,
        statusChangedAt: PATCH_AT,
      },
    })

    expect(screen.getByText("Done")).toBeInTheDocument()
    expect(screen.queryByText("Working")).not.toBeInTheDocument()
  })
})

describe("SubagentEvent actions", () => {
  it("flips to cancelled on a won race and defers to the server on a lost one", async () => {
    const cancel = vi.spyOn(subagentsApi, "cancel").mockResolvedValue({ cancelled: true })
    const info = vi.spyOn(toast, "info").mockImplementation(() => "")

    const won = renderCard({ activity: LIVE_SESSION })
    await userEvent.click(screen.getByRole("button", { name: "Card actions" }))
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel subagent" }))
    await waitFor(() => expect(screen.getByText("Cancelled")).toBeInTheDocument())
    expect(cancel).toHaveBeenCalledWith(WS, CREATED_PAYLOAD.subagentId)
    expect(info).not.toHaveBeenCalled()
    won.unmount()

    cancel.mockResolvedValue({ cancelled: false })
    renderCard({ activity: LIVE_SESSION })
    await userEvent.click(screen.getByRole("button", { name: "Card actions" }))
    await userEvent.click(screen.getByRole("menuitem", { name: "Cancel subagent" }))
    await waitFor(() => expect(info).toHaveBeenCalledWith("This subagent already finished"))
    expect(screen.getByText("Working")).toBeInTheDocument()
  })

  it("flips back to working on a requeue and yields to a newer server patch", async () => {
    const requeue = vi.spyOn(subagentsApi, "requeue").mockResolvedValue({ requeued: true })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const tree = (patch: StreamEvent) => (
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[`/w/${WS}/s/stream_1`]}>
            <PanelProvider>
              <SubagentEvent event={createdEvent()} workspaceId={WS} statusPatch={patch} />
            </PanelProvider>
          </MemoryRouter>
        </TooltipProvider>
      </QueryClientProvider>
    )
    const view = render(tree(statusPatch("failed", { statusNote: "turn_failed" })))

    await userEvent.click(screen.getByRole("button", { name: "Card actions" }))
    await userEvent.click(screen.getByRole("menuitem", { name: "Try again" }))
    await waitFor(() => expect(screen.getByText("Working")).toBeInTheDocument())
    expect(requeue).toHaveBeenCalledWith(WS, CREATED_PAYLOAD.subagentId)

    // A patch the requeue did not race supersedes the local flip: the server's
    // word is the one on screen.
    view.rerender(tree(statusPatch("cancelled")))
    expect(screen.getByText("Cancelled")).toBeInTheDocument()
    expect(screen.queryByText("Working")).not.toBeInTheDocument()
  })
})
