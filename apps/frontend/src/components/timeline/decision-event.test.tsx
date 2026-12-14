import { beforeEach, describe, expect, it, vi } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type {
  AgentApprovalCard,
  AgentApprovalSubject,
  DecisionRequest,
  DecisionResolvedEventPayload,
  StreamEvent,
} from "@threahq/types"
import { toast } from "sonner"
import { decisionsApi } from "@/api"
import { ApiError } from "@/api/client"
import * as hooksModule from "@/hooks"
import * as useWorkspacesModule from "@/hooks/use-workspaces"
import * as decisionCacheModule from "@/lib/crypto/decision-cache"
import * as decisionCardModule from "@/lib/crypto/decision-card"
import * as e2eSessionModule from "@/stores/e2e-session-store"
import * as streamStoreModule from "@/stores/stream-store"
import * as workspaceStoreModule from "@/stores/workspace-store"
import { PanelProvider } from "@/contexts"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DecisionEvent } from "./decision-event"

const BOT = { id: "bot_1", name: "Kris's Runner" }

beforeEach(() => {
  vi.restoreAllMocks()
  vi.spyOn(hooksModule, "useActors").mockReturnValue({
    getActorName: (actorId: string | null) => (actorId === "usr_kris" ? "Kristoffer Remback" : "Someone"),
    getBot: (botId: string) => (botId === BOT.id ? BOT : undefined),
    getActorAvatar: () => ({ fallback: "K", avatarUrl: null }),
  } as unknown as ReturnType<typeof hooksModule.useActors>)
  vi.spyOn(useWorkspacesModule, "useWorkspaceUserId").mockReturnValue("usr_kris")
})

function decision(overrides: Partial<DecisionRequest> = {}): DecisionRequest {
  return {
    id: "dec_1",
    workspaceId: "ws_1",
    streamId: "stream_1",
    requesterBotId: BOT.id,
    title: "Force-push the rebased branch?",
    bodyMarkdown: "The rebase dropped **two** commits.",
    options: [
      { id: "opt_yes", label: "Force-push", tone: "primary" },
      { id: "opt_wait", label: "Wait for me", tone: "neutral" },
      { id: "opt_abort", label: "Abort", tone: "destructive" },
    ],
    allowNote: false,
    status: "open",
    version: 3,
    createdAt: "2026-09-16T09:00:00.000Z",
    updatedAt: "2026-09-16T09:00:00.000Z",
    ...overrides,
  }
}

function requestedEvent(request: DecisionRequest, approval?: AgentApprovalCard): StreamEvent {
  return {
    id: "evt_decision",
    streamId: "stream_1",
    sequence: "20",
    broadcastSequence: "12",
    eventType: "decision:requested",
    actorId: BOT.id,
    actorType: "bot",
    createdAt: "2026-09-16T09:00:00.000Z",
    payload: { decisionId: request.id, decision: request, ...(approval ? { approval } : {}) },
  }
}

function renderCard(opts?: {
  request?: DecisionRequest
  statusPatch?: DecisionResolvedEventPayload
  approval?: AgentApprovalCard
}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
        <TooltipProvider>
          <PanelProvider>
            <DecisionEvent
              event={requestedEvent(opts?.request ?? decision(), opts?.approval)}
              workspaceId="ws_1"
              streamId="stream_1"
              statusPatch={opts?.statusPatch}
            />
          </PanelProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

describe("DecisionEvent", () => {
  it("resolves with the clicked option, the typed note and the card's version, then flips in place", async () => {
    const resolve = vi.spyOn(decisionsApi, "resolve").mockResolvedValue({
      decision: decision({
        status: "resolved",
        version: 4,
        resolution: {
          optionId: "opt_yes",
          note: "only if CI is green",
          decidedBy: "usr_kris",
          decidedAt: "2026-09-16T09:05:00.000Z",
        },
      }),
    })
    const success = vi.spyOn(toast, "success")

    renderCard({ request: decision({ allowNote: true }) })
    await userEvent.type(screen.getByLabelText("Note (optional)"), "only if CI is green")
    await userEvent.click(screen.getByRole("button", { name: "Force-push" }))

    expect(resolve).toHaveBeenCalledWith("ws_1", "dec_1", {
      optionId: "opt_yes",
      note: "only if CI is green",
      version: 3,
    })
    await waitFor(() => expect(screen.queryByRole("button", { name: "Wait for me" })).not.toBeInTheDocument())
    expect(screen.getByRole("button", { name: /Force-push/ })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText("only if CI is green")).toBeInTheDocument()
    expect(success).not.toHaveBeenCalled()
  })

  it("reconciles from the server when the resolve lost the race", async () => {
    vi.spyOn(decisionsApi, "resolve").mockRejectedValue(
      new ApiError(
        409,
        "DECISION_NOT_OPEN",
        "Decision is not open",
        decision({
          status: "resolved",
          version: 4,
          resolution: { optionId: "opt_abort", decidedBy: "usr_kris", decidedAt: "2026-09-16T09:05:00.000Z" },
        }) as unknown as Record<string, unknown>
      )
    )
    const info = vi.spyOn(toast, "info").mockImplementation(() => "")

    renderCard()
    await userEvent.click(screen.getByRole("button", { name: "Force-push" }))

    await waitFor(() => expect(screen.getByRole("button", { name: /Abort/ })).toHaveAttribute("aria-disabled", "true"))
    expect(screen.queryByRole("button", { name: "Force-push" })).not.toBeInTheDocument()
    expect(info).toHaveBeenCalledTimes(1)
  })

  it("renders the authoritative resolved patch: chosen label, decider, note, no buttons", () => {
    renderCard({
      statusPatch: {
        decisionId: "dec_1",
        status: "resolved",
        version: 4,
        resolution: {
          optionId: "opt_abort",
          note: "the branch is shared",
          decidedBy: "usr_kris",
          decidedAt: "2026-09-16T09:05:00.000Z",
        },
      },
    })

    expect(screen.getByRole("button", { name: /Abort/ })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText(/Kristoffer Remback/)).toBeInTheDocument()
    expect(screen.getByText("the branch is shared")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Force-push" })).not.toBeInTheDocument()
  })

  it("does not let a lower-version patch regress a higher one it already applied", () => {
    const { rerender } = renderCard({
      statusPatch: {
        decisionId: "dec_1",
        status: "resolved",
        version: 5,
        resolution: { optionId: "opt_abort", decidedBy: "usr_kris", decidedAt: "2026-09-16T09:05:00.000Z" },
      },
    })
    expect(screen.getByRole("button", { name: /Abort/ })).toBeInTheDocument()

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws_1/s/stream_1"]}>
          <TooltipProvider>
            <PanelProvider>
              <DecisionEvent
                event={requestedEvent(decision())}
                workspaceId="ws_1"
                streamId="stream_1"
                statusPatch={{
                  decisionId: "dec_1",
                  status: "cancelled",
                  version: 4,
                }}
              />
            </PanelProvider>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )

    expect(screen.getByRole("button", { name: /Abort/ })).toBeInTheDocument()
    expect(screen.queryByText("Cancelled")).not.toBeInTheDocument()
  })

  it("renders a cancelled request as terminal with no buttons", () => {
    renderCard({ request: decision({ status: "cancelled" }) })
    expect(screen.getByText("Cancelled")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Force-push" })).not.toBeInTheDocument()
  })

  it("renders an agent approval card asked by a user key and resolves it", async () => {
    const approval = decision({
      requesterBotId: undefined,
      requesterUserApiKeyId: "uak_1",
      title: 'Your agent (key "laptop") wants to disconnect the Linear integration',
      bodyMarkdown: undefined,
      options: [
        { id: "deny", label: "Deny", tone: "destructive" },
        { id: "approve", label: "Approve", tone: "primary" },
      ],
    })
    const resolve = vi.spyOn(decisionsApi, "resolve").mockResolvedValue({
      decision: { ...approval, status: "resolved", version: 4 },
    })

    renderCard({ request: approval })
    expect(screen.getByText("Your agent")).toBeInTheDocument()
    expect(screen.getByText(/wants to disconnect the Linear integration/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Approve" }))

    expect(resolve).toHaveBeenCalledWith("ws_1", "dec_1", { optionId: "approve", version: 3 })
  })

  it("renders the plain title card when the approval kind is newer than this client", () => {
    const unknownKind = { kind: "transferOwnership", member: { userId: "usr_1", name: "Ada" } }
    renderCard({
      request: decision({
        requesterBotId: undefined,
        requesterUserApiKeyId: "uak_1",
        title: 'Your agent (key "laptop") wants to transfer ownership to Ada',
        bodyMarkdown: undefined,
        options: [
          { id: "deny", label: "Deny", tone: "destructive" },
          { id: "approve", label: "Approve", tone: "primary" },
        ],
      }),
      approval: { requesterKeyName: "laptop", subject: unknownKind as unknown as AgentApprovalSubject },
    })

    expect(screen.getByText(/wants to transfer ownership to Ada/)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Approve" })).toBeInTheDocument()
  })
})

describe("DecisionEvent (native agent approval card)", () => {
  const member = { userId: "usr_mia", name: "Mia Chen" }
  const none = { names: [], count: 0 }
  const removeMember: AgentApprovalSubject = {
    kind: "removeMember",
    member,
    revokedKeys: { names: ["mia-laptop", "notion-sync"], count: 2 },
    messageCount: 1284,
    channelCount: 6,
    dmCount: 3,
  }

  function grantKey(id: string | null): AgentApprovalSubject {
    return {
      kind: "grantKeyAdminScopes",
      key: { id, name: "ci" },
      addedScopes: ["members:write"],
      alsoGrantedScopes: id ? [] : ["messages:read"],
      keptScopes: id ? ["messages:read"] : [],
      expiresAt: null,
    }
  }

  function approvalRequest(overrides: Partial<DecisionRequest> = {}): DecisionRequest {
    return decision({
      requesterBotId: undefined,
      requesterUserApiKeyId: "uak_1",
      title: 'Your agent (key "laptop-claude") wants to remove Mia Chen from "Acme"',
      bodyMarkdown: undefined,
      allowNote: true,
      options: [
        { id: "deny", label: "Deny", tone: "destructive" },
        { id: "approve", label: "Approve", tone: "primary" },
      ],
      expiresAt: new Date(Date.now() + 14 * 60_000).toISOString(),
      ...overrides,
    })
  }

  function card(subject: AgentApprovalSubject): AgentApprovalCard {
    return { requesterKeyName: "laptop-claude", subject }
  }

  beforeEach(() => {
    vi.spyOn(workspaceStoreModule, "useWorkspaceFromStore").mockReturnValue({
      id: "ws_1",
      name: "Acme",
      slug: "acme",
      iconKey: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      _cachedAt: 0,
    })
    vi.spyOn(workspaceStoreModule, "useWorkspaceStreams").mockReturnValue([
      { id: "stream_deploys", type: "channel", slug: "deploys", displayName: "deploys" },
    ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceStreams>)
  })

  it.each<[AgentApprovalSubject, string]>([
    [removeMember, "Remove"],
    [{ kind: "inviteMembers", emails: ["a@x.test", "b@x.test", "c@x.test"], role: "admin" }, "Invite 3"],
    [{ kind: "changeMemberRole", member, fromRole: "member", toRole: "admin", gainedScopes: [] }, "Make admin"],
    [{ kind: "changeMemberRole", member, fromRole: "admin", toRole: "member", gainedScopes: [] }, "Make member"],
    [
      {
        kind: "archiveBot",
        bot: { id: "bot_9", name: "Deploy Bot" },
        revokedKeys: none,
        channelStreamIds: ["stream_deploys", "stream_hidden"],
      },
      "Archive",
    ],
    [grantKey("uak_2"), "Grant"],
    [{ kind: "disconnectIntegration", provider: "github", accountName: "acme", repositories: none }, "Disconnect"],
  ])("renders %# natively with Deny and the action button", (subject, action) => {
    renderCard({ request: approvalRequest(), approval: card(subject) })

    expect(screen.getByText("laptop-claude")).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Deny" })).toBeInTheDocument()
    expect(screen.getByRole("button", { name: action })).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument()
    expect(screen.queryByText(/wants to/)).not.toBeInTheDocument()
  })

  it("names the impact of removing a member and the countdown", () => {
    renderCard({ request: approvalRequest(), approval: card(removeMember) })

    expect(screen.getByText("Mia Chen")).toBeInTheDocument()
    expect(screen.getByText("2 API keys")).toBeInTheDocument()
    expect(screen.getByText("notion-sync")).toBeInTheDocument()
    expect(screen.getByText("1,284 messages")).toBeInTheDocument()
    expect(screen.getByText("6 channels, 3 DMs")).toBeInTheDocument()
    expect(screen.getByLabelText("Expires in 14m")).toBeInTheDocument()
  })

  it("labels visible bot channels and folds the rest into +N", () => {
    renderCard({
      request: approvalRequest(),
      approval: card({
        kind: "archiveBot",
        bot: { id: "bot_9", name: "Deploy Bot" },
        revokedKeys: none,
        channelStreamIds: ["stream_deploys", "stream_hidden"],
      }),
    })

    expect(screen.getByText("#deploys")).toBeInTheDocument()
    expect(screen.getByText("+1")).toBeInTheDocument()
  })

  it("marks a key being created as a new key whose scopes it gets, and an existing key as keeping its scopes", () => {
    const { unmount } = renderCard({ request: approvalRequest(), approval: card(grantKey(null)) })
    expect(screen.getByText("New key")).toBeInTheDocument()
    expect(screen.getByText("Also gets")).toBeInTheDocument()
    expect(screen.queryByText("Keeps")).not.toBeInTheDocument()
    unmount()

    renderCard({ request: approvalRequest(), approval: card(grantKey("uak_2")) })
    expect(screen.queryByText("New key")).not.toBeInTheDocument()
    expect(screen.getByText("Keeps")).toBeInTheDocument()
    expect(screen.queryByText("Also gets")).not.toBeInTheDocument()
  })

  it("sends the note for the agent and shows the outcome from the response", async () => {
    const request = approvalRequest()
    const resolve = vi.spyOn(decisionsApi, "resolve").mockResolvedValue({
      decision: {
        ...request,
        status: "resolved",
        version: 4,
        resolution: {
          optionId: "approve",
          note: "Offboarding ticket OPS-212",
          decidedBy: "usr_kris",
          decidedAt: "2026-09-16T09:05:00.000Z",
        },
      },
    })

    renderCard({ request, approval: card(removeMember) })
    const note = screen.getByLabelText("Note for your agent (optional)")
    expect(note).toHaveAttribute("placeholder", "Note for your agent (optional)")
    await userEvent.type(note, "Offboarding ticket OPS-212")
    await userEvent.click(screen.getByRole("button", { name: "Remove" }))

    expect(resolve).toHaveBeenCalledWith("ws_1", "dec_1", {
      optionId: "approve",
      note: "Offboarding ticket OPS-212",
      version: 3,
    })
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Approved/ })).toHaveAttribute("aria-disabled", "true")
    )
    expect(screen.queryByRole("button", { name: "Deny" })).not.toBeInTheDocument()
    expect(screen.getByText("Offboarding ticket OPS-212")).toBeInTheDocument()
  })

  it("flips an open card to approved from a decision:resolved patch", () => {
    renderCard({
      request: approvalRequest(),
      approval: card(removeMember),
      statusPatch: {
        decisionId: "dec_1",
        status: "resolved",
        version: 4,
        resolution: { optionId: "approve", decidedBy: "usr_kris", decidedAt: "2026-09-16T09:05:00.000Z" },
      },
    })

    expect(screen.getByRole("button", { name: /Approved/ })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText("Kristoffer Remback")).toBeInTheDocument()
    expect(screen.queryByText("1,284 messages")).not.toBeInTheDocument()
  })

  it("shows a denial with the quoted note", () => {
    renderCard({
      request: approvalRequest({
        status: "resolved",
        resolution: {
          optionId: "deny",
          note: "She's on leave, not gone. Keep her.",
          decidedBy: "usr_kris",
          decidedAt: "2026-09-16T09:05:00.000Z",
        },
      }),
      approval: card(removeMember),
    })

    expect(screen.getByRole("button", { name: /Denied/ })).toHaveAttribute("aria-disabled", "true")
    expect(screen.getByText("She's on leave, not gone. Keep her.")).toBeInTheDocument()
  })

  it("shows an expired request with no buttons and no countdown", () => {
    renderCard({
      request: approvalRequest({ status: "expired", expiresAt: new Date(Date.now() - 3_600_000).toISOString() }),
      approval: card(removeMember),
    })

    expect(screen.getByText("Expired")).toBeInTheDocument()
    expect(screen.getByText("1h ago")).toBeInTheDocument()
    expect(screen.queryByRole("button")).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/Expires in/)).not.toBeInTheDocument()
  })
})

describe("DecisionEvent (sealed card)", () => {
  const PLACEHOLDER = "\u200b"

  function sealedDecision(overrides: Partial<DecisionRequest> = {}): DecisionRequest {
    return decision({
      title: PLACEHOLDER,
      bodyMarkdown: PLACEHOLDER,
      options: [
        { id: "opt_yes", label: PLACEHOLDER, tone: "primary" },
        { id: "opt_wait", label: PLACEHOLDER, tone: "neutral" },
      ],
      ciphertext: "Y2lwaGVy",
      envelope: { v: 2, keyGeneration: 1, iv: "aXY=", aad: "YWFk" },
      ...overrides,
    })
  }

  function unlock() {
    vi.spyOn(e2eSessionModule, "useE2eSession").mockReturnValue({
      status: "unlocked",
      keyId: "ek_1",
      publicKey: null,
      privateKey: {} as CryptoKey,
      deviceTrusted: true,
      error: null,
    } as ReturnType<typeof e2eSessionModule.useE2eSession>)
    vi.spyOn(streamStoreModule, "useStreamFromStore").mockReturnValue({
      id: "stream_1",
      rootStreamId: null,
    } as ReturnType<typeof streamStoreModule.useStreamFromStore>)
    vi.spyOn(decisionCacheModule, "requestSealedDecision").mockResolvedValue({ status: "pending", value: null })
    vi.spyOn(decisionCacheModule, "requestSealedDecisionNote").mockResolvedValue({ status: "pending", value: null })
  }

  function cacheCard(value: { title: string; bodyMarkdown?: string; optionLabels: Record<string, string> }) {
    vi.spyOn(decisionCacheModule, "getCachedSealedDecision").mockReturnValue({ status: "decrypted", value })
  }

  it("shows a lock notice and no way to answer while the session is locked", () => {
    renderCard({ request: sealedDecision({ allowNote: true }) })

    expect(screen.getByText("Unlock this scratchpad to read this decision")).toBeInTheDocument()
    expect(screen.queryByRole("button", { name: /.+/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText("Note (optional)")).not.toBeInTheDocument()
  })

  it("seals the note and sends it in place of the plaintext one", async () => {
    unlock()
    cacheCard({ title: "Force-push?", optionLabels: { opt_yes: "Force-push", opt_wait: "Wait for me" } })
    const envelope = { v: 2, keyGeneration: 1, iv: "aXY=", aad: "bm90ZQ==" }
    const seal = vi
      .spyOn(decisionCardModule, "sealDecisionNote")
      .mockResolvedValue({ ciphertext: "c2VhbGVk", envelope })
    const resolve = vi.spyOn(decisionsApi, "resolve").mockResolvedValue({
      decision: sealedDecision({
        status: "resolved",
        version: 4,
        resolution: {
          optionId: "opt_yes",
          noteCiphertext: "c2VhbGVk",
          noteEnvelope: envelope,
          decidedBy: "usr_kris",
          decidedAt: "2026-09-16T09:05:00.000Z",
        },
      }),
    })

    renderCard({ request: sealedDecision({ allowNote: true }) })
    await userEvent.type(screen.getByLabelText("Note (optional)"), "only if CI is green")
    await userEvent.click(screen.getByRole("button", { name: "Force-push" }))

    await waitFor(() => expect(resolve).toHaveBeenCalled())
    expect(seal).toHaveBeenCalledWith(
      expect.objectContaining({
        decisionId: "dec_1",
        streamId: "stream_1",
        decidedBy: "usr_kris",
        note: "only if CI is green",
      })
    )
    expect(resolve).toHaveBeenCalledWith("ws_1", "dec_1", {
      optionId: "opt_yes",
      note: undefined,
      sealedNote: { ciphertext: "c2VhbGVk", envelope },
      version: 3,
    })
  })

  it("keeps the answer unsent when the note can't be sealed", async () => {
    unlock()
    cacheCard({ title: "Force-push?", optionLabels: { opt_yes: "Force-push", opt_wait: "Wait for me" } })
    vi.spyOn(decisionCardModule, "sealDecisionNote").mockRejectedValue(new Error("no key"))
    const resolve = vi.spyOn(decisionsApi, "resolve")
    const error = vi.spyOn(toast, "error")

    renderCard({ request: sealedDecision({ allowNote: true }) })
    await userEvent.type(screen.getByLabelText("Note (optional)"), "only if CI is green")
    await userEvent.click(screen.getByRole("button", { name: "Force-push" }))

    await waitFor(() => expect(error).toHaveBeenCalledWith("Couldn't seal your note"))
    expect(resolve).not.toHaveBeenCalled()
  })
})
