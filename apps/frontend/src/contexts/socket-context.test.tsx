import { act, fireEvent, render, screen } from "@/test"
import { expect, it, vi } from "vitest"
import { io } from "socket.io-client"
import { api } from "@/api/client"
import { SocketProvider, useRetrySocketConnection, useSocketStatus } from "./socket-context"

function ConnectionProbe() {
  const status = useSocketStatus()
  const retryConnection = useRetrySocketConnection()

  return (
    <>
      <output>{status}</output>
      <button onClick={retryConnection}>Retry connection</button>
    </>
  )
}

it("should restart config and socket attempts on manual retry and connect when the service recovers", async () => {
  vi.useFakeTimers()
  const handlers = new Map<string, (error?: Error) => void>()
  const connect = vi.fn()
  let active = true
  const createSocket = vi.mocked(io)
  createSocket.mockReturnValue({
    get active() {
      return active
    },
    connect,
    on: (event: string, handler: (error?: Error) => void) => handlers.set(event, handler),
    io: { on: vi.fn() },
    close: vi.fn(),
    emit: vi.fn(),
  } as unknown as ReturnType<typeof io>)
  const fetchConfig = vi.spyOn(api, "get").mockRejectedValue(new Error("network down"))
  const view = render(
    <SocketProvider workspaceId="workspace_socket_retry">
      <ConnectionProbe />
    </SocketProvider>
  )

  try {
    await act(() => vi.advanceTimersByTimeAsync(7000))
    expect(screen.getByRole("status")).toHaveTextContent("disconnected")

    fetchConfig.mockResolvedValue({ region: "test", wsUrl: "https://socket.example.test" })
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry connection" })))
    expect(screen.getByRole("status")).toHaveTextContent("reconnecting")

    expect(createSocket).toHaveBeenCalledOnce()
    act(() => handlers.get("connect_error")?.(new Error("host unreachable")))
    expect(screen.getByRole("status")).toHaveTextContent("reconnecting")
    active = false
    act(() => handlers.get("connect_error")?.(new Error("connection denied")))
    expect(screen.getByRole("status")).toHaveTextContent("disconnected")
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry connection" })))
    expect(connect).toHaveBeenCalledOnce()

    act(() => handlers.get("connect")?.())
    expect(screen.getByRole("status")).toHaveTextContent("connected")

    act(() => handlers.get("disconnect")?.())
    expect(screen.getByRole("status")).toHaveTextContent("disconnected")
  } finally {
    view.unmount()
    fetchConfig.mockRestore()
    vi.useRealTimers()
  }
})

vi.hoisted(() => vi.resetModules())
vi.mock("socket.io-client", () => ({ io: vi.fn() }))
