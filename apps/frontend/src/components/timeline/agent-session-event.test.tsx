import { spyOnExport } from "@/test/spy"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import type { ActiveAgentSession, StreamEvent } from "@threahq/types"
import * as contextsModule from "@/contexts"
import * as hooksModule from "@/hooks"
import * as relativeTimeModule from "@/components/relative-time"
import * as agentTraceModule from "@/hooks/use-agent-trace"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { AgentSessionStep } from "@threahq/types"
import { seedAgentActivity, updateAgentSessionProgress, resetAgentActivityStore } from "@/stores/agent-activity-store"
import { groupTimelineItems } from "./event-list"
import { AgentSessionEvent } from "./agent-session-event"

const WS = "ws_1"

function liveSession(sessionId: string, overrides: Partial<ActiveAgentSession> = {}): ActiveAgentSession {
  return {
    sessionId,
    streamId: "stream_1",
    rootStreamId: "stream_1",
    personaName: "Ariadne",
    startedAt: "2026-02-19T18:00:00.000Z",
    ...overrides,
  }
}

function traceResult(steps: AgentSessionStep[]): ReturnType<typeof agentTraceModule.useAgentTrace> {
  return {
    steps,
    streamingContent: {},
    streamingSubsteps: {},
    session: null,
    relatedSessions: [],
    persona: null,
    status: "running",
    isLoading: false,
    error: null,
  }
}

beforeEach(() => {
  vi.restoreAllMocks()
  resetAgentActivityStore()
  vi.spyOn(agentTraceModule, "useAgentTrace").mockReturnValue(traceResult([]))
  vi.spyOn(contextsModule, "useTrace").mockReturnValue({
    getTraceUrl: (sessionId: string) => `/trace/${sessionId}`,
  } as ReturnType<typeof contextsModule.useTrace>)
  spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
    <span>just now</span>
  )) as unknown as typeof relativeTimeModule.RelativeTime)
})

function createSessionEvent(eventType: StreamEvent["eventType"], payload: unknown): StreamEvent {
  return {
    id: `event_${eventType}`,
    streamId: "stream_1",
    sequence: "1",
    eventType,
    payload,
    actorId: "persona_1",
    actorType: "persona",
    createdAt: "2026-02-19T18:00:00.000Z",
  }
}

function renderEvent(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>
  )
}

describe("AgentSessionEvent", () => {
  it("should display source-less work and its completion through the existing timeline card", () => {
    const started = createSessionEvent("agent_session:started", {
      sessionId: "session_attached",
      personaId: "persona_1",
      personaName: "T3 Code",
      triggerMessageId: null,
      startedAt: "2026-02-19T18:00:00.000Z",
    })
    const card = (events: StreamEvent[]) => {
      const item = groupTimelineItems(events, "usr_1")[0]!
      if (item.type !== "session_group") throw new Error("Expected session card")
      return (
        <AgentSessionEvent
          workspaceId={WS}
          events={item.events}
          sessionVersion={item.sessionVersion}
          onStopSession={vi.fn()}
        />
      )
    }
    const view = renderEvent(card([started]))
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument()
    expect(screen.getByText("T3 Code is working…")).toBeInTheDocument()
    view.unmount()
    renderEvent(
      card([
        started,
        createSessionEvent("agent_session:completed", {
          sessionId: "session_attached",
          stepCount: 1,
          messageCount: 1,
          duration: 1000,
          completedAt: "2026-02-19T18:00:01.000Z",
        }),
      ])
    )
    expect(screen.getByText("Session complete")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument()
  })

  describe("Interrupted / retrying", () => {
    const startedEvent = createSessionEvent("agent_session:started", {
      sessionId: "session_int",
      personaId: "persona_1",
      personaName: "Ariadne",
      triggerMessageId: "msg_1",
      startedAt: "2026-02-19T18:00:00.000Z",
    })
    const interruptedEvent = createSessionEvent("agent_session:interrupted", {
      sessionId: "session_int",
      stepCount: 2,
      attempt: 0,
      maxAttempts: 5,
      error: "Error: boom",
      interruptedAt: "2026-02-19T18:00:05.000Z",
    })

    it("renders the retrying state with the interrupted snapshot step count", () => {
      renderEvent(<AgentSessionEvent workspaceId={WS} events={[startedEvent, interruptedEvent]} />)

      expect(screen.getByText("Interrupted, retrying…")).toBeInTheDocument()
      expect(screen.getByText("2 steps")).toBeInTheDocument()
      expect(screen.queryByText("Session failed")).not.toBeInTheDocument()
    })

    it("a later completed supersedes the interrupt (the successful retry wins)", () => {
      const completedEvent = createSessionEvent("agent_session:completed", {
        sessionId: "session_int",
        stepCount: 3,
        messageCount: 1,
        duration: 1000,
        completedAt: "2026-02-19T18:00:09.000Z",
      })

      renderEvent(<AgentSessionEvent workspaceId={WS} events={[startedEvent, interruptedEvent, completedEvent]} />)

      expect(screen.getByText("Session complete")).toBeInTheDocument()
      expect(screen.queryByText("Interrupted, retrying…")).not.toBeInTheDocument()
    })

    it("a terminal failed supersedes the interrupt (retries exhausted)", () => {
      const failedEvent = createSessionEvent("agent_session:failed", {
        sessionId: "session_int",
        stepCount: 2,
        error: "Error: boom",
        traceId: "session_int",
        failedAt: "2026-02-19T18:00:09.000Z",
      })

      renderEvent(<AgentSessionEvent workspaceId={WS} events={[startedEvent, interruptedEvent, failedEvent]} />)

      expect(screen.getByText("Session failed")).toBeInTheDocument()
      expect(screen.queryByText("Interrupted, retrying…")).not.toBeInTheDocument()
    })
  })

  describe("Spend-denied failure", () => {
    it("says which limit stopped the session instead of a bare failure", () => {
      const startedEvent = createSessionEvent("agent_session:started", {
        sessionId: "session_spend",
        personaId: "persona_1",
        personaName: "Ariadne",
        triggerMessageId: "msg_1",
        startedAt: "2026-02-19T18:00:00.000Z",
      })
      const failedEvent = createSessionEvent("agent_session:failed", {
        sessionId: "session_spend",
        stepCount: 1,
        error: "AI spend limit reached",
        spendDenial: "user_agent_allowance",
        traceId: "session_spend",
        failedAt: "2026-02-19T18:00:02.000Z",
      })

      renderEvent(<AgentSessionEvent workspaceId={WS} events={[startedEvent, failedEvent]} />)

      expect(screen.getByText("Session stopped")).toBeInTheDocument()
      expect(screen.getByText("Agent allowance used up").parentElement).toHaveTextContent(
        "1 step 2.0s Agent allowance used up"
      )
      expect(screen.queryByText("Session failed")).not.toBeInTheDocument()
      expect(screen.queryByText(/Error during execution/)).not.toBeInTheDocument()
    })
  })

  describe("Enclave reconnect timeout", () => {
    it("should tell the owner to reopen Threa when the enclave could not reconnect in time", () => {
      const startedEvent = createSessionEvent("agent_session:started", {
        sessionId: "session_parked",
        personaId: "persona_1",
        personaName: "Ariadne",
        triggerMessageId: "msg_1",
        startedAt: "2026-02-19T18:15:00.000Z",
      })
      const failedEvent = createSessionEvent("agent_session:failed", {
        sessionId: "session_parked",
        stepCount: 0,
        failureKind: "enclave_reconnect_timeout",
        traceId: "session_parked",
        failedAt: "2026-02-19T18:15:00.000Z",
      })

      renderEvent(<AgentSessionEvent workspaceId={WS} events={[startedEvent, failedEvent]} />)

      expect(screen.getByText("Couldn't reconnect in time")).toBeInTheDocument()
      expect(screen.getByText("Open Threa while unlocked, then ask again")).toBeInTheDocument()
      expect(screen.queryByText(/step/)).not.toBeInTheDocument()
      expect(screen.queryByText("Session failed")).not.toBeInTheDocument()
      expect(screen.queryByText(/Error during execution/)).not.toBeInTheDocument()
    })
  })

  describe("Stop / Redirect actions", () => {
    const runningEvents: StreamEvent[] = [
      createSessionEvent("agent_session:started", {
        sessionId: "session_run",
        personaId: "persona_1",
        personaName: "Ariadne",
        triggerMessageId: "msg_1",
        startedAt: "2026-02-19T18:00:00.000Z",
      }),
    ]

    it("renders neither button once the session is terminal", () => {
      const events: StreamEvent[] = [
        ...runningEvents,
        createSessionEvent("agent_session:completed", {
          sessionId: "session_run",
          stepCount: 1,
          messageCount: 1,
          duration: 1000,
          completedAt: "2026-02-19T18:00:01.000Z",
        }),
      ]

      renderEvent(<AgentSessionEvent workspaceId={WS} events={events} onStopSession={vi.fn()} />)

      expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument()
      expect(screen.queryByRole("button", { name: "Redirect" })).not.toBeInTheDocument()
    })

    it("Stop calls the abort handler with the session id", () => {
      const onStopSession = vi.fn()
      renderEvent(<AgentSessionEvent workspaceId={WS} events={runningEvents} onStopSession={onStopSession} />)

      fireEvent.click(screen.getByRole("button", { name: "Stop" }))

      expect(onStopSession).toHaveBeenCalledWith("session_run")
    })

    it("should focus the zone's composer and show the hint when Redirect is clicked", () => {
      const focusAtEnd = vi.spyOn(hooksModule, "focusAtEnd").mockImplementation(() => undefined)

      render(
        <div data-editor-zone="main">
          <MemoryRouter>
            <AgentSessionEvent workspaceId={WS} events={runningEvents} onStopSession={vi.fn()} />
          </MemoryRouter>
          <div data-testid="zone-editor" contentEditable />
        </div>
      )

      const zoneEditor = screen.getByTestId("zone-editor")
      const rects = {
        length: 1,
        item: (index: number) => (index === 0 ? ({ width: 1, height: 1 } as DOMRect) : null),
        0: { width: 1, height: 1 } as DOMRect,
      } as unknown as DOMRectList
      vi.spyOn(zoneEditor, "getClientRects").mockReturnValue(rects)
      vi.spyOn(zoneEditor, "getBoundingClientRect").mockReturnValue({
        top: 100,
        bottom: 140,
        left: 0,
        right: 300,
      } as DOMRect)

      fireEvent.click(screen.getByRole("button", { name: "Redirect" }))

      expect(focusAtEnd.mock.calls).toEqual([[zoneEditor]])
      expect(screen.getByText("Ariadne will fold your message into the current work")).toBeInTheDocument()
    })
  })
})

describe("AgentSessionEvent live progress", () => {
  const runningEvents: StreamEvent[] = [
    createSessionEvent("agent_session:started", {
      sessionId: "session_live",
      personaId: "persona_1",
      personaName: "Ariadne",
      triggerMessageId: "msg_1",
      startedAt: "2026-02-19T18:00:00.000Z",
    }),
  ]

  it("shows the store's step count on first render and follows a progress tick", () => {
    seedAgentActivity(WS, [liveSession("session_live", { stepCount: 3, messageCount: 1 })])

    renderEvent(<AgentSessionEvent workspaceId={WS} events={runningEvents} />)

    expect(screen.getByText("1 message sent").parentElement).toHaveTextContent("3 steps 1 message sent")

    act(() => updateAgentSessionProgress(WS, "session_live", { stepCount: 4, messageCount: 2 }))

    expect(screen.getByText("2 messages sent").parentElement).toHaveTextContent("4 steps 2 messages sent")
  })
})

describe("AgentSessionEvent effects", () => {
  function startedEvent(sessionId = "session_fx") {
    return createSessionEvent("agent_session:started", {
      sessionId,
      personaId: "persona_1",
      personaName: "Ariadne",
      triggerMessageId: "msg_1",
      startedAt: "2026-02-19T18:00:00.000Z",
    })
  }

  function completedEvent(effects: unknown[], sessionId = "session_fx") {
    return createSessionEvent("agent_session:completed", {
      sessionId,
      stepCount: 3,
      messageCount: 1,
      duration: 1000,
      effects,
      completedAt: "2026-02-19T18:00:01.000Z",
    })
  }

  function renderInWorkspace(events: StreamEvent[]) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
          <Routes>
            <Route
              path="/w/:workspaceId/s/:streamId"
              element={<AgentSessionEvent workspaceId={WS} events={events} />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  function toolStep(
    stepNumber: number,
    step: Partial<AgentSessionStep> & Pick<AgentSessionStep, "effects">
  ): AgentSessionStep {
    return {
      id: `step_${stepNumber}`,
      sessionId: "session_fx",
      stepNumber,
      stepType: "tool_call",
      startedAt: "2026-02-19T18:00:00.000Z",
      ...step,
    } as AgentSessionStep
  }

  beforeEach(() => {
    vi.spyOn(agentTraceModule, "useAgentTrace").mockReturnValue(traceResult([]))
  })

  it("renders one row per labelled effect", () => {
    renderInWorkspace([
      startedEvent(),
      completedEvent([
        { kind: "memo", label: "Saved a memo", target: "memo_1" },
        { kind: "delegation", label: "Delegated the audit", target: "dlg_1" },
      ]),
    ])

    expect(screen.getByText("Saved a memo")).toBeInTheDocument()
    expect(screen.getByText("Delegated the audit")).toBeInTheDocument()
  })

  it("drops the effects of a step the guardian denied", async () => {
    vi.spyOn(agentTraceModule, "useAgentTrace").mockReturnValue(
      traceResult([
        toolStep(1, { effects: [{ kind: "memo", label: "Allowed memo", target: "memo_1" }] }),
        toolStep(2, {
          effects: [{ kind: "memo", label: "Denied memo", target: "memo_2" }],
          verification: { status: "denied", reason: "no" },
        } as Partial<AgentSessionStep> & Pick<AgentSessionStep, "effects">),
      ])
    )

    renderInWorkspace([startedEvent()])

    expect(await screen.findByText("Allowed memo")).toBeInTheDocument()
    expect(screen.queryByText("Denied memo")).not.toBeInTheDocument()
  })

  it("keeps an interrupted attempt's writes and streams the retry's onto the end", async () => {
    const interrupted = createSessionEvent("agent_session:interrupted", {
      sessionId: "session_fx",
      stepCount: 2,
      attempt: 0,
      maxAttempts: 5,
      error: "Error: boom",
      interruptedAt: "2026-02-19T18:00:05.000Z",
      effects: [{ kind: "memo", label: "Memo A", target: "memo_1" }],
    })
    vi.spyOn(agentTraceModule, "useAgentTrace").mockReturnValue(
      traceResult([
        toolStep(1, { effects: [{ kind: "memo", label: "Memo A", target: "memo_1" }] }),
        toolStep(2, { effects: [{ kind: "memo", label: "Memo B", target: "memo_2" }] }),
      ])
    )

    renderInWorkspace([startedEvent(), interrupted])

    const rows = await screen.findAllByRole("button", { name: /Memo [AB]/ })
    expect(rows.map((r) => r.textContent)).toEqual(["Memo A›", "Memo B›"])
  })

  it("hands over to the payload union on completion without duplicating a row", async () => {
    vi.spyOn(agentTraceModule, "useAgentTrace").mockReturnValue(
      traceResult([toolStep(1, { effects: [{ kind: "memo", label: "Saved a memo", target: "memo_1" }] })])
    )

    renderInWorkspace([startedEvent(), completedEvent([{ kind: "memo", label: "Saved a memo", target: "memo_1" }])])

    expect(await screen.findAllByRole("button", { name: /Saved a memo/ })).toHaveLength(1)
  })

  it("unions effects across the interrupted and completed payloads, deduped", () => {
    const shared = { kind: "memo", label: "Saved a memo", target: "memo_1" }
    renderInWorkspace([
      startedEvent(),
      createSessionEvent("agent_session:interrupted", {
        sessionId: "session_fx",
        stepCount: 2,
        attempt: 0,
        maxAttempts: 3,
        error: "boom",
        effects: [shared, { kind: "settings", target: "theme", before: "light", after: "dark" }],
        interruptedAt: "2026-02-19T18:00:00.500Z",
      }),
      completedEvent([shared]),
    ])

    expect(screen.getAllByText("Saved a memo")).toHaveLength(1)
    expect(screen.getByText(/dark/)).toBeInTheDocument()
  })

  it("should list every attempt's writes when a session was interrupted twice before completing", async () => {
    const interruptedAttempt = (attempt: number, effect: { kind: string; label: string; target: string }) => ({
      ...createSessionEvent("agent_session:interrupted", {
        sessionId: "session_fx",
        stepCount: 1,
        attempt,
        maxAttempts: 5,
        error: "boom",
        effects: [effect],
        interruptedAt: `2026-02-19T18:00:0${attempt}.500Z`,
      }),
      id: `event_interrupted_${attempt}`,
    })

    renderInWorkspace([
      startedEvent(),
      interruptedAttempt(0, { kind: "memo", label: "Memo A", target: "memo_1" }),
      interruptedAttempt(1, { kind: "memo", label: "Memo B", target: "memo_2" }),
      completedEvent([{ kind: "memo", label: "Memo C", target: "memo_3" }]),
    ])

    const rows = await screen.findAllByRole("button", { name: /Memo [ABC]/ })
    expect(rows.map((row) => row.textContent)).toEqual(["Memo A›", "Memo B›", "Memo C›"])
  })
})
