import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { streamsApi } from "@/api"
import { JoinChannelBar } from "./join-channel-bar"
import type { StreamMember } from "@threahq/types"

const mockJoin = vi.fn()

const mockMembership: StreamMember = {
  streamId: "stream_1",
  memberId: "member_1",
  notificationLevel: null,
  joinedAt: "2025-01-01T00:00:00Z",
}

describe("JoinChannelBar", () => {
  const defaultProps = {
    workspaceId: "ws_1",
    streamId: "stream_1",
    streamName: "general",
    onJoined: vi.fn(),
  }

  beforeEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
    mockJoin.mockReset()
    mockJoin.mockResolvedValue(mockMembership)
    vi.spyOn(streamsApi, "join").mockImplementation((...args: Parameters<typeof streamsApi.join>) => mockJoin(...args))
  })

  it("should call onJoined with membership on success", async () => {
    render(<JoinChannelBar {...defaultProps} />)

    await userEvent.click(screen.getByRole("button", { name: "Join Channel" }))

    await waitFor(() => {
      expect(defaultProps.onJoined).toHaveBeenCalledWith(mockMembership)
    })
  })

  it("should show error message when join fails", async () => {
    mockJoin.mockRejectedValue(new Error("Forbidden"))

    render(<JoinChannelBar {...defaultProps} />)

    await userEvent.click(screen.getByRole("button", { name: "Join Channel" }))

    await waitFor(() => {
      expect(screen.getByText("Forbidden")).toBeInTheDocument()
    })
    expect(defaultProps.onJoined).not.toHaveBeenCalled()
  })
})
