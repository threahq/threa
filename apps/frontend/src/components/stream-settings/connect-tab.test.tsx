import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useState } from "react"
import { StreamConnectionErrorCodes, StreamTypes, type Stream, type StreamConnection } from "@threahq/types"
import { act, render, screen, userEvent, waitFor, within } from "@/test"
import { clearStreamConnections, clearWorkspaceActorTables } from "@/test/workspace-rows"
import { ApiError } from "@/api/client"
import { streamConnectionsApi } from "@/api/stream-connections"
import * as contextsModule from "@/contexts"
import { putStreamConnection } from "@/stores/stream-connections-store"
import { ConnectTab } from "./connect-tab"

function makeStream(overrides: Partial<Stream> = {}): Stream {
  return {
    id: "stream_design",
    workspaceId: "ws_host",
    type: StreamTypes.CHANNEL,
    displayName: null,
    slug: "design",
    description: null,
    visibility: "public",
    parentStreamId: null,
    rootStreamId: null,
    companionMode: "off",
    companionPersonaId: null,
    createdBy: "user_1",
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    archivedAt: null,
    ...overrides,
  }
}

function makeConnection(overrides: Partial<StreamConnection> = {}): StreamConnection {
  return {
    id: "strconn_1",
    role: "host",
    state: "invited",
    revision: 1,
    streamId: "stream_design",
    remoteWorkspaceId: null,
    remoteWorkspaceIconKey: null,
    remoteWorkspaceName: null,
    partnerVisibility: null,
    invitedBy: "user_1",
    acceptedBy: null,
    expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    ...overrides,
  }
}

function makePartner(id: string, name: string): StreamConnection {
  return makeConnection({
    id,
    state: "active",
    revision: 2,
    remoteWorkspaceId: `ws_${name.toLowerCase()}`,
    remoteWorkspaceName: name,
  })
}

const WAITING = "Waiting for a workspace to accept."

/** Holds created links the way the settings dialog does, so they outlive the tab. */
function DialogHarness({ stream, showTab }: { stream: Stream; showTab: boolean }) {
  const [inviteLinks, setInviteLinks] = useState<ReadonlyMap<string, string>>(() => new Map())
  if (!showTab) return null
  return (
    <ConnectTab
      workspaceId="ws_host"
      stream={stream}
      inviteLinks={inviteLinks}
      onInviteLinkCreated={(connectionId, url) => setInviteLinks((links) => new Map(links).set(connectionId, url))}
    />
  )
}

function renderTab(stream = makeStream()) {
  const view = render(<DialogHarness stream={stream} showTab />)
  return {
    hideTab: () => view.rerender(<DialogHarness stream={stream} showTab={false} />),
    showTab: () => view.rerender(<DialogHarness stream={stream} showTab />),
  }
}

/** A partner's accept, or any other change, reaching this device over the socket. */
async function receiveUpdate(connection: StreamConnection) {
  await act(() => putStreamConnection("ws_host", connection))
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard")

describe("ConnectTab", () => {
  beforeEach(async () => {
    vi.restoreAllMocks()
    vi.spyOn(contextsModule, "usePreferences").mockReturnValue({
      preferences: { timeFormat: "24h" },
    } as unknown as ReturnType<typeof contextsModule.usePreferences>)
    await clearStreamConnections()
    await clearWorkspaceActorTables()
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalClipboard) Object.defineProperty(navigator, "clipboard", originalClipboard)
    else Reflect.deleteProperty(navigator, "clipboard")
  })

  it("should show the new link once and let the admin copy it when they create an invite", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([])
    const createInvite = vi
      .spyOn(streamConnectionsApi, "createInvite")
      .mockResolvedValue({ connection: makeConnection(), token: "tok_secret" })
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true })

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Create invite link" }))

    const link = await screen.findByLabelText("Invite link")
    expect(createInvite).toHaveBeenCalledWith("ws_host", "stream_design")
    expect(link).toHaveValue(`${window.location.origin}/connections/tok_secret`)
    await userEvent.click(screen.getByRole("button", { name: "Copy link" }))
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/connections/tok_secret`)
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument()
  })

  it("should return to the share prompt when the admin revokes the pending invite", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([makeConnection()])
    const revoke = vi
      .spyOn(streamConnectionsApi, "revoke")
      .mockResolvedValue(makeConnection({ state: "revoked", revision: 2 }))

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }))

    await waitFor(() => expect(screen.queryByText(WAITING)).not.toBeInTheDocument())
    expect(screen.getByRole("button", { name: "Create invite link" })).toBeEnabled()
    expect(revoke).toHaveBeenCalledWith("ws_host", "strconn_1")
  })

  it("should list every connected workspace and every pending invite, newest first, when the channel has several", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] })
    vi.setSystemTime(new Date(2026, 9, 1, 10, 0))
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([
      makePartner("strconn_1", "Beta"),
      makePartner("strconn_2", "Gamma"),
      makeConnection({ id: "strconn_3", expiresAt: new Date(2026, 9, 1, 10, 30).toISOString() }),
      makeConnection({ id: "strconn_4", expiresAt: new Date(2026, 9, 1, 10, 45).toISOString() }),
    ])

    renderTab()

    await screen.findByText("Beta")
    expect({
      rows: screen.getAllByRole("listitem").map((item) => item.textContent),
      createLink: screen.getByRole("button", { name: "Create invite link" }).hasAttribute("disabled"),
    }).toEqual({
      rows: ["GammaDisconnect", "BetaDisconnect", `${WAITING}Expires 10:45.Revoke`, `${WAITING}Expires 10:30.Revoke`],
      createLink: false,
    })
  })

  it("should revoke only the chosen link and keep the other pending invites", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([
      makeConnection({ id: "strconn_1" }),
      makeConnection({ id: "strconn_2" }),
      makeConnection({ id: "strconn_3" }),
    ])
    const revoke = vi
      .spyOn(streamConnectionsApi, "revoke")
      .mockResolvedValue(makeConnection({ id: "strconn_2", state: "revoked", revision: 2 }))

    renderTab()
    await userEvent.click((await screen.findAllByRole("button", { name: "Revoke" }))[1])

    await waitFor(() => expect(screen.getAllByText(WAITING)).toHaveLength(2))
    expect({
      revoked: revoke.mock.calls,
      revokeButtons: screen.getAllByRole("button", { name: "Revoke" }).length,
    }).toEqual({
      revoked: [["ws_host", "strconn_2"]],
      revokeButtons: 2,
    })
  })

  it("should keep the new link when the tab's load started before the create and lands after it", async () => {
    await putStreamConnection("ws_host", makePartner("strconn_1", "Beta"))
    let landLoad!: (connections: StreamConnection[]) => void
    vi.spyOn(streamConnectionsApi, "list").mockReturnValue(new Promise((resolve) => (landLoad = resolve)))
    vi.spyOn(streamConnectionsApi, "createInvite").mockResolvedValue({
      connection: makeConnection({ id: "strconn_2" }),
      token: "tok_secret",
    })

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Create invite link" }))
    await screen.findByLabelText("Invite link")
    await act(async () => landLoad([makePartner("strconn_1", "Beta")]))

    expect(screen.getByLabelText("Invite link")).toHaveValue(`${window.location.origin}/connections/tok_secret`)
    expect(screen.getByText("Beta")).toBeInTheDocument()
  })

  it("should list the partner and say they accepted first when a revoke races their accept", async () => {
    vi.spyOn(streamConnectionsApi, "list")
      .mockResolvedValueOnce([makeConnection()])
      .mockResolvedValue([makePartner("strconn_1", "Beta")])
    vi.spyOn(streamConnectionsApi, "revoke").mockRejectedValue(
      new ApiError(409, StreamConnectionErrorCodes.ALREADY_ACCEPTED, "already accepted")
    )

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Revoke" }))

    const alert = await screen.findByRole("alert")
    const partner = screen.getByText("Beta")
    expect({
      message: alert.textContent,
      aboveLists: Boolean(alert.compareDocumentPosition(partner) & Node.DOCUMENT_POSITION_FOLLOWING),
      revoke: screen.queryByRole("button", { name: "Revoke" }),
    }).toEqual({ message: "Another workspace already accepted this invite.", aboveLists: true, revoke: null })
  })

  it("should drop the partner from the list when the admin confirms disconnecting them", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([makePartner("strconn_1", "Beta")])
    const disconnect = vi
      .spyOn(streamConnectionsApi, "disconnect")
      .mockResolvedValue({ ...makePartner("strconn_1", "Beta"), state: "revoked", revision: 3 })

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }))
    const dialog = await screen.findByRole("alertdialog")
    await userEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }))

    await waitFor(() => expect(screen.queryByText("Beta")).not.toBeInTheDocument())
    expect(disconnect).toHaveBeenCalledWith("ws_host", "strconn_1")
  })

  it("should say the workspace is gone and refresh the list when it was already disconnected elsewhere", async () => {
    vi.spyOn(streamConnectionsApi, "list")
      .mockResolvedValueOnce([makePartner("strconn_1", "Beta")])
      .mockResolvedValue([])
    vi.spyOn(streamConnectionsApi, "disconnect").mockRejectedValue(
      new ApiError(404, StreamConnectionErrorCodes.NOT_FOUND, "not found")
    )

    renderTab()
    await userEvent.click(await screen.findByRole("button", { name: "Disconnect" }))
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }))

    expect(await screen.findByRole("alert")).toHaveTextContent("This workspace is no longer connected.")
    await waitFor(() => expect(screen.queryByText("Beta")).not.toBeInTheDocument())
  })

  it("should let a partner admin disconnect from the host but not from the other partners, and offer no invite, when the channel came from another workspace", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([
      makeConnection({
        id: "strconn_2",
        role: "peer",
        state: "active",
        revision: 2,
        remoteWorkspaceId: "ws_gamma",
        remoteWorkspaceName: "Gamma",
      }),
      makeConnection({
        id: "strconn_1",
        role: "partner",
        state: "active",
        revision: 2,
        remoteWorkspaceId: "ws_acme",
        remoteWorkspaceName: "Acme",
        partnerVisibility: "private",
      }),
    ])

    renderTab(makeStream({ originWorkspaceId: "ws_acme" }))

    const rows = await screen.findAllByRole("listitem")
    expect({
      rows: rows.map((row) => ({
        name: row.textContent?.replace(/Disconnect$/, ""),
        disconnect: within(row).queryByRole("button", { name: "Disconnect" }) !== null,
      })),
      reason: screen.getByText("Only the workspace this channel comes from can share it.").id,
      invite: screen.queryByRole("button", { name: "Create invite link" }),
    }).toEqual({
      rows: [
        { name: "Gamma", disconnect: false },
        { name: "Acme", disconnect: true },
      ],
      reason: "setting-stream-connect-description",
      invite: null,
    })
  })

  it("should show the partner as soon as their accept reaches this device", async () => {
    vi.spyOn(streamConnectionsApi, "list").mockResolvedValue([makeConnection()])

    renderTab()
    expect(await screen.findByText(WAITING)).toBeInTheDocument()
    await receiveUpdate(makePartner("strconn_1", "Beta"))

    expect(await screen.findByText("Beta")).toBeInTheDocument()
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
  })

  it("should load the connections again after the socket reconnects, keeping the current ones on screen meanwhile", async () => {
    let reconnects = 0
    vi.spyOn(contextsModule, "useSocketReconnectCount").mockImplementation(() => reconnects)
    let finishReload!: (connections: StreamConnection[]) => void
    vi.spyOn(streamConnectionsApi, "list")
      .mockResolvedValueOnce([makeConnection()])
      .mockReturnValue(new Promise((resolve) => (finishReload = resolve)))

    const tab = renderTab()
    expect(await screen.findByText(WAITING)).toBeInTheDocument()
    reconnects = 1
    tab.showTab()

    await waitFor(() => expect(streamConnectionsApi.list).toHaveBeenCalledTimes(2))
    expect(screen.getByText(WAITING)).toBeInTheDocument()
    await act(async () => finishReload([makePartner("strconn_1", "Beta")]))

    expect(await screen.findByText("Beta")).toBeInTheDocument()
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
  })

  it("should keep showing the cached invites and offer a retry when the load fails", async () => {
    await putStreamConnection("ws_host", makeConnection())
    vi.spyOn(streamConnectionsApi, "list").mockRejectedValue(new ApiError(500, "INTERNAL", "boom"))

    renderTab()

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load this channel's connections.")
    expect(screen.getByText(WAITING)).toBeInTheDocument()
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument()
  })
})
