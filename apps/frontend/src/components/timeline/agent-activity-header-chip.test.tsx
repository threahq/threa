import { beforeEach, describe, it, expect, vi } from "vitest"
import { act, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { ActiveAgentSession } from "@threahq/types"
import * as contextsModule from "@/contexts"
import { seedAgentActivity, resetAgentActivityStore } from "@/stores/agent-activity-store"
import { AgentActivityHeaderChip } from "./agent-activity-header-chip"

const workspaceId = "ws_1"
const streamId = "stream_parent"
const threadStreamId = "stream_thread"

function session(overrides: Partial<ActiveAgentSession> = {}): ActiveAgentSession {
  return {
    sessionId: "session_1",
    streamId,
    rootStreamId: streamId,
    parentAnchorId: null,
    personaName: "Ariadne",
    startedAt: "2026-04-19T12:00:00.000Z",
    currentStepType: "workspace_search",
    stepCount: 3,
    messageCount: 0,
    substep: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  resetAgentActivityStore()
  vi.spyOn(contextsModule, "useTrace").mockReturnValue({
    getTraceUrl: (id: string) => `/trace/${id}`,
  } as ReturnType<typeof contextsModule.useTrace>)
})

/**
 * The two headers that mount the chip: the stream page scopes it to the stream
 * it has open, the thread panel to the panel's own stream.
 */
function renderBothHeaders() {
  return render(
    <MemoryRouter>
      <div data-testid="stream-header">
        <AgentActivityHeaderChip workspaceId={workspaceId} streamId={streamId} />
      </div>
      <div data-testid="panel-header">
        <AgentActivityHeaderChip workspaceId={workspaceId} streamId={threadStreamId} />
      </div>
    </MemoryRouter>
  )
}

describe("AgentActivityHeaderChip", () => {
  it("lights the thread's own header and leaves the parent stream's header idle", () => {
    seedAgentActivity(workspaceId, [
      session({ streamId: threadStreamId, rootStreamId: streamId, parentAnchorId: "msg_anchor" }),
    ])

    renderBothHeaders()

    expect(within(screen.getByTestId("panel-header")).getByRole("link")).toHaveAttribute(
      "aria-label",
      "Ariadne is working — open agent trace"
    )
    expect(within(screen.getByTestId("stream-header")).queryByRole("link")).toBeNull()
  })

  it("lights up when a session starts after the header mounted", () => {
    renderBothHeaders()
    expect(within(screen.getByTestId("panel-header")).queryByRole("link")).toBeNull()

    act(() => seedAgentActivity(workspaceId, [session({ streamId: threadStreamId, parentAnchorId: "msg_anchor" })]))

    expect(within(screen.getByTestId("panel-header")).getByRole("link")).toHaveTextContent("Ariadne")
    expect(within(screen.getByTestId("stream-header")).queryByRole("link")).toBeNull()
  })

  it("clears when the session leaves the running set", () => {
    seedAgentActivity(workspaceId, [session()])
    renderBothHeaders()
    expect(within(screen.getByTestId("stream-header")).getByRole("link")).toBeInTheDocument()

    act(() => seedAgentActivity(workspaceId, []))

    expect(within(screen.getByTestId("stream-header")).queryByRole("link")).toBeNull()
  })
})
