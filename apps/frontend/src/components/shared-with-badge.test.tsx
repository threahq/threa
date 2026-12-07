import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { getWorkspaceIconUrl, type ConnectedWorkspace } from "@threahq/types"
import { ServicesProvider, type StreamService } from "@/contexts"
import { streamKeys } from "@/hooks/use-streams"
import { SharedWithBadge } from "./shared-with-badge"

const WORKSPACE_ID = "ws_1"
const GLOBEX_ICON = "avatars/ws_globex/workspace/1700000000000"

function renderBadge(
  connected: Record<string, ConnectedWorkspace[]>,
  stream: { id: string; rootStreamId?: string | null }
) {
  const queryClient = new QueryClient()
  for (const [streamId, connectedWorkspaces] of Object.entries(connected)) {
    queryClient.setQueryData(streamKeys.bootstrap(WORKSPACE_ID, streamId), {
      members: [],
      botMemberIds: [],
      connectedWorkspaces,
    })
  }
  return render(
    <QueryClientProvider client={queryClient}>
      {/* No socket is provided, so the bootstrap is read from the seeded cache and never fetched. */}
      <ServicesProvider services={{ streams: {} as StreamService }}>
        <MemoryRouter>
          <SharedWithBadge workspaceId={WORKSPACE_ID} stream={stream} />
        </MemoryRouter>
      </ServicesProvider>
    </QueryClientProvider>
  )
}

describe("SharedWithBadge", () => {
  it("should name the root channel's connected workspaces when the stream is a thread", async () => {
    renderBadge(
      {
        stream_shared: [
          { id: "ws_globex", name: "Globex", iconKey: null },
          { id: "ws_initech", name: "Initech", iconKey: null },
        ],
        stream_thread: [],
      },
      { id: "stream_thread", rootStreamId: "stream_shared" }
    )

    expect(await screen.findByText("Shared with Globex, Initech")).toBeTruthy()
  })

  it("should show the workspace's icon instead of the building glyph when a connected workspace has one", async () => {
    const { container } = renderBadge(
      {
        stream_shared: [
          { id: "ws_globex", name: "Globex", iconKey: GLOBEX_ICON },
          { id: "ws_initech", name: "Initech", iconKey: null },
        ],
      },
      { id: "stream_shared" }
    )

    await screen.findByText("Shared with Globex, Initech")
    expect({
      images: Array.from(container.querySelectorAll("img")).map((img) => img.getAttribute("src")),
      glyph: container.querySelector("svg.lucide") !== null,
    }).toEqual({ images: [getWorkspaceIconUrl("ws_globex", GLOBEX_ICON, 64)], glyph: false })
  })

  it("should show the building glyph and no image when no connected workspace has an icon", async () => {
    const { container } = renderBadge(
      { stream_shared: [{ id: "ws_globex", name: "Globex", iconKey: null }] },
      { id: "stream_shared" }
    )

    await screen.findByText("Shared with Globex")
    expect({
      images: container.querySelectorAll("img").length,
      glyph: container.querySelector("svg.lucide") !== null,
    }).toEqual({ images: 0, glyph: true })
  })
})
