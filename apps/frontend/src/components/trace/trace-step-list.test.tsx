import { spyOnExport } from "@/test/spy"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { PI_TOOL_TRACE_FORMAT, PiToolTraceSectionLabels, type AgentSessionStep } from "@threahq/types"
import { TraceStepList } from "./trace-step-list"
import * as relativeTimeModule from "@/components/relative-time"
import { clearDecryptCache, seedDecryption } from "@/lib/crypto/decrypt-cache"

function toolUse(id: string, stepNumber: number, headline: string): AgentSessionStep {
  return createStep({
    id,
    stepNumber,
    content: JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline,
      sections: [{ label: PiToolTraceSectionLabels.ARGUMENTS, body: "Arguments omitted for safety.", lang: null }],
    }),
  })
}

function toolResult(id: string, stepNumber: number, headline: string): AgentSessionStep {
  return createStep({
    id,
    stepNumber,
    content: JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline,
      sections: [{ label: PiToolTraceSectionLabels.OUTPUT, body: "Tool output omitted for safety.", lang: null }],
    }),
  })
}

function lifecycleStep(id: string, stepNumber: number, headline: string, overrides: Partial<AgentSessionStep> = {}) {
  return createStep({
    id,
    stepNumber,
    content: JSON.stringify({ format: PI_TOOL_TRACE_FORMAT, headline, sections: [] }),
    ...overrides,
  })
}

function createStep(overrides: Partial<AgentSessionStep> = {}): AgentSessionStep {
  return {
    id: "step_1",
    sessionId: "session_1",
    stepNumber: 1,
    stepType: "tool_call",
    content: JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "Run bash",
      sections: [{ label: PiToolTraceSectionLabels.OUTPUT, body: "first output line", lang: null }],
    }),
    startedAt: "2026-02-19T18:00:00.000Z",
    completedAt: "2026-02-19T18:00:01.000Z",
    ...overrides,
  }
}

function thinking(id: string, stepNumber: number, content: string): AgentSessionStep {
  return createStep({ id, stepNumber, stepType: "thinking", content })
}

function listElement(steps: AgentSessionStep[], isSessionRunning = false, highlightMessageId: string | null = null) {
  return (
    <MemoryRouter>
      <TraceStepList
        steps={steps}
        highlightMessageId={highlightMessageId}
        workspaceId="ws_1"
        streamId="stream_1"
        isSessionRunning={isSessionRunning}
      />
    </MemoryRouter>
  )
}

function renderList(steps: AgentSessionStep[], isSessionRunning = false, highlightMessageId: string | null = null) {
  return render(listElement(steps, isSessionRunning, highlightMessageId))
}

describe("TraceStepList", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    clearDecryptCache()
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  it("keeps thinking top-level and groups each following run of bot tools beneath it", () => {
    renderList([
      thinking("think_1", 1, "First plan"),
      createStep({ id: "tool_1", stepNumber: 2 }),
      createStep({ id: "tool_2", stepNumber: 3 }),
      thinking("think_2", 4, "Revised plan"),
      createStep({ id: "tool_3", stepNumber: 5 }),
    ])

    expect(screen.getByText("First plan")).toBeInTheDocument()
    expect(screen.getByText("Revised plan")).toBeInTheDocument()
    expect(screen.getByText("2 tool calls")).toBeInTheDocument()
    expect(screen.getByText("1 tool call")).toBeInTheDocument()
    expect(screen.getAllByRole("button", { name: /working/i })).toHaveLength(2)
    expect(screen.queryByText(/0 errors/)).not.toBeInTheDocument()
  })

  it.each([false, true])("should keep tools collapsed with null message IDs when running is %s", async (running) => {
    const user = userEvent.setup()
    const step = { ...createStep(), messageId: null } as unknown as AgentSessionStep
    renderList([thinking("think_1", 0, "Visible thinking prose"), step], running)

    const trigger = screen.getByRole("button", { name: /working/i })
    expect(screen.getByText("Visible thinking prose")).toBeInTheDocument()
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByText("Tool Call")).not.toBeInTheDocument()

    await user.click(trigger)
    expect(screen.getByText("Tool Call")).toBeInTheDocument()

    await user.click(trigger)
    expect(trigger).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByText("Tool Call")).not.toBeInTheDocument()
  })

  it("should reveal a highlighted response and let the user collapse it again", async () => {
    const user = userEvent.setup()
    const steps = [createStep({ stepType: "message_sent", content: "Linked response", messageId: "msg_reply" })]
    const view = renderList(steps)
    expect(screen.queryByText("Linked response")).not.toBeInTheDocument()

    view.rerender(listElement(steps, false, "msg_reply"))
    expect(screen.getByText("Linked response")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Response" })).toHaveAttribute("aria-expanded", "true")

    await user.click(screen.getByRole("button", { name: "Response" }))
    expect(screen.queryByText("Linked response")).not.toBeInTheDocument()

    view.rerender(listElement([...steps], false, "msg_reply"))
    expect(screen.queryByText("Linked response")).not.toBeInTheDocument()
  })

  it("previews the latest tool in the active phase and summarises settled phases as chips", () => {
    renderList(
      [
        thinking("think_1", 1, "First plan"),
        createStep({
          id: "tool_1",
          stepNumber: 2,
          content: JSON.stringify({
            format: PI_TOOL_TRACE_FORMAT,
            headline: "Read old file",
            sections: [{ label: PiToolTraceSectionLabels.OUTPUT, body: "old preview", lang: null }],
          }),
        }),
        thinking("think_2", 3, "Next plan"),
        createStep({
          id: "tool_2",
          stepNumber: 4,
          content: JSON.stringify({
            format: PI_TOOL_TRACE_FORMAT,
            headline: "Run current test",
            sections: [{ label: PiToolTraceSectionLabels.OUTPUT, body: "latest preview", lang: null }],
          }),
        }),
        createStep({ id: "reply_1", stepNumber: 5, stepType: "message_sent", content: "Done" }),
      ],
      true
    )

    expect(screen.getAllByText("Working")).toHaveLength(2)
    expect(screen.getByText("Working in progress")).toBeInTheDocument()
    expect(screen.getByText("Run current test")).toBeInTheDocument()
    expect(screen.getByText("latest preview")).toBeInTheDocument()
    expect(screen.getByText("Read old file")).toBeInTheDocument()
    expect(screen.queryByText("old preview")).not.toBeInTheDocument()
  })

  it("should keep an existing phase collapsed when a live tool error arrives", () => {
    const initial = [thinking("think_1", 1, "Plan"), createStep({ id: "tool_1", stepNumber: 2 })]
    const view = renderList(initial, true)

    expect(screen.getByRole("button", { name: /working/i })).toHaveAttribute("aria-expanded", "false")

    view.rerender(
      listElement(
        [
          ...initial,
          createStep({
            id: "tool_2",
            stepNumber: 3,
            stepType: "tool_error",
            content: JSON.stringify({
              format: PI_TOOL_TRACE_FORMAT,
              headline: "Run bash",
              sections: [{ label: PiToolTraceSectionLabels.ERROR_OUTPUT, body: "live boom", lang: null }],
            }),
          }),
        ],
        true
      )
    )

    expect(screen.getByRole("button", { name: /working/i })).toHaveAttribute("aria-expanded", "false")
    expect(screen.getByText("1 error")).toBeInTheDocument()
  })

  it("should keep errors collapsed until the user opens their tool group", async () => {
    const user = userEvent.setup()
    renderList([
      thinking("think_1", 1, "Plan"),
      createStep({ id: "tool_1", stepNumber: 2 }),
      createStep({
        id: "tool_2",
        stepNumber: 3,
        stepType: "tool_error",
        content: JSON.stringify({
          format: PI_TOOL_TRACE_FORMAT,
          headline: "Run bash",
          sections: [{ label: PiToolTraceSectionLabels.ERROR_OUTPUT, body: "boom stack", lang: null }],
        }),
      }),
    ])

    expect(screen.getByText(/1 error/)).toBeInTheDocument()
    expect(screen.queryByText("boom stack")).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /working/i }))
    expect(screen.getByText("boom stack")).toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: /working/i }))
    expect(screen.queryByText("boom stack")).not.toBeInTheDocument()
  })

  it("counts paired use/result steps as one call each and collapses repeats into one chip", () => {
    renderList([
      toolUse("use_1", 1, "Running shell command"),
      toolResult("res_1", 2, "Running shell command"),
      toolUse("use_2", 3, "Running shell command"),
      toolResult("res_2", 4, "Running shell command"),
    ])

    expect(screen.getByText("2 tool calls")).toBeInTheDocument()
    expect(screen.getByText("Running shell command ×2")).toBeInTheDocument()
    expect(screen.queryByText("Running shell command")).not.toBeInTheDocument()
  })

  it("counts a parallel batch whose results come back out of order", () => {
    renderList([
      toolUse("use_1", 1, "Running shell command"),
      toolUse("use_2", 2, "Reading file src/app.ts"),
      toolResult("res_2", 3, "Reading file src/app.ts"),
      toolResult("res_1", 4, "Running shell command"),
    ])

    expect(screen.getByText("2 tool calls")).toBeInTheDocument()
  })

  it("binds a result whose headline degraded to the open call instead of fabricating one", () => {
    renderList([toolUse("use_1", 1, "Running shell command"), toolResult("res_1", 2, "Used bash")])

    expect(screen.getByText("1 tool call")).toBeInTheDocument()
    expect(screen.getByText("Running shell command")).toBeInTheDocument()
    expect(screen.queryByText("Used bash")).not.toBeInTheDocument()
  })

  it("groups and chips sealed steps from the decrypt cache", () => {
    const sealedContent = (headline: string, label: string) =>
      JSON.stringify({ format: PI_TOOL_TRACE_FORMAT, headline, sections: [{ label, body: "sealed", lang: null }] })
    seedDecryption("sealed_use", {
      contentMarkdown: sealedContent("Running shell command", PiToolTraceSectionLabels.ARGUMENTS),
      contentJson: { type: "doc", content: [] },
    })
    seedDecryption("sealed_result", {
      contentMarkdown: sealedContent("Running shell command", PiToolTraceSectionLabels.OUTPUT),
      contentJson: { type: "doc", content: [] },
    })

    renderList([
      createStep({ id: "sealed_use", stepNumber: 1, content: undefined }),
      createStep({ id: "sealed_result", stepNumber: 2, content: undefined }),
    ])

    expect(screen.getByText("1 tool call")).toBeInTheDocument()
    expect(screen.getByText("Running shell command")).toBeInTheDocument()
  })

  it("should chip a sealed step when its decryption lands after the first render", async () => {
    const sealedContent = (headline: string, label: string) =>
      JSON.stringify({ format: PI_TOOL_TRACE_FORMAT, headline, sections: [{ label, body: "sealed", lang: null }] })
    renderList([
      createStep({ id: "late_use", stepNumber: 1, content: undefined }),
      createStep({ id: "late_result", stepNumber: 2, content: undefined }),
    ])
    expect(screen.queryByText("Running shell command")).not.toBeInTheDocument()

    act(() => {
      seedDecryption("late_use", {
        contentMarkdown: sealedContent("Running shell command", PiToolTraceSectionLabels.ARGUMENTS),
        contentJson: { type: "doc", content: [] },
      })
      seedDecryption("late_result", {
        contentMarkdown: sealedContent("Running shell command", PiToolTraceSectionLabels.OUTPUT),
        contentJson: { type: "doc", content: [] },
      })
    })

    expect(await screen.findByText("Running shell command")).toBeInTheDocument()
  })

  it("spins the Working header while a lifecycle row is still running, then shows the summed duration", () => {
    const done = [
      lifecycleStep("tool_1", 1, "read_file: a.ts", { duration: 500 }),
      lifecycleStep("tool_2", 2, "read_file: b.ts", { duration: 1000 }),
    ]
    const after = thinking("think_4", 4, "Reading the output")
    const view = renderList(
      [...done, lifecycleStep("tool_3", 3, "terminal: ls", { completedAt: undefined }), after],
      true
    )

    expect(screen.getByText("3 tool calls")).toBeInTheDocument()
    expect(screen.getByText("Working in progress")).toBeInTheDocument()

    view.rerender(listElement([...done, lifecycleStep("tool_3", 3, "terminal: ls", { duration: 1500 }), after], true))

    expect(screen.getByText("Working complete")).toBeInTheDocument()
    expect(screen.getByText("3.0s")).toBeInTheDocument()
  })

  it("does not bind a later result to an in-flight arguments-only row", () => {
    renderList([
      createStep({
        id: "tool_1",
        stepNumber: 1,
        completedAt: undefined,
        content: JSON.stringify({
          format: PI_TOOL_TRACE_FORMAT,
          headline: "Read: a.ts",
          sections: [{ label: PiToolTraceSectionLabels.ARGUMENTS, body: "a.ts", lang: null }],
        }),
      }),
      toolResult("tool_2", 2, "Used tool"),
    ])

    expect(screen.getByText("2 tool calls")).toBeInTheDocument()
  })
})
