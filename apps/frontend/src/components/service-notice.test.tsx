import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createMemoryRouter } from "react-router-dom"
import { setCachedWsConfig } from "@/lib/cached-ws-config"
import { ServiceNotice } from "./service-notice"

const message =
  "Threa is experiencing an outage. Messages and workspaces may be unavailable. We’re working to restore service."

function mountNotice(enabled = true) {
  const queryClient = new QueryClient()
  const router = createMemoryRouter([{ path: "/workspaces" }, { path: "/w/:workspaceId/*" }], {
    initialEntries: ["/workspaces"],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <ServiceNotice enabled={enabled} router={router}>
        <input aria-label="Message draft" />
      </ServiceNotice>
    </QueryClientProvider>
  )
  return { queryClient, router }
}

afterEach(() => {
  localStorage.clear()
  focusManager.setFocused(undefined)
  vi.unstubAllGlobals()
})

describe("ServiceNotice", () => {
  it("refreshes the notice independently of the route and retains it through failed responses", async () => {
    const fetchStatus = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ message: null }))
      .mockResolvedValueOnce(Response.json({ message }))
      .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("<html>App shell</html>"))
      .mockResolvedValueOnce(Response.json({ message: null }))
    vi.stubGlobal("fetch", fetchStatus)

    const { queryClient } = mountNotice()
    const draft = screen.getByRole("textbox", { name: "Message draft" })
    const refresh = () => act(() => queryClient.refetchQueries())

    await waitFor(() => expect(queryClient.getQueryData(["service-status"])).toEqual({ message: null }))
    expect(screen.getByRole("status")).toBeEmptyDOMElement()
    expect(fetchStatus).toHaveBeenCalledWith("/service-status.json", expect.objectContaining({ cache: "no-store" }))

    await refresh()
    expect(await screen.findByText(message)).toHaveAttribute("role", "status")

    await refresh()
    await refresh()
    expect(screen.getByRole("status")).toHaveTextContent(message)

    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await waitFor(() => expect(screen.getByRole("status")).toBeEmptyDOMElement())
    expect(screen.getByRole("textbox", { name: "Message draft" })).toBe(draft)
  })

  it("updates the banner with workspace navigation and fresh config without another request", async () => {
    const regions = { "eu-north-1": "Messages are delayed.", "us-east-1": "Uploads are delayed." }
    const fetchStatus = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ message: null, regions }))
      .mockResolvedValueOnce(Response.json({ message, regions }))
      .mockResolvedValueOnce(Response.json({ message: null, regions }))
    vi.stubGlobal("fetch", fetchStatus)
    setCachedWsConfig("eu", { region: "eu-north-1", wsUrl: "wss://edge.example/ws" })
    const { queryClient, router } = mountNotice()
    const banner = screen.getByRole("status")
    const draft = screen.getByRole("textbox")

    await screen.findByText("Europe (Stockholm): Messages are delayed.")
    expect(banner).toHaveTextContent("US East (Virginia): Uploads are delayed.")

    await act(() => router.navigate("/w/eu/setup"))
    expect(banner).toHaveTextContent("Europe (Stockholm): Messages are delayed.")
    expect(banner).not.toHaveTextContent("Uploads are delayed.")

    await act(() => router.navigate("/w/us"))
    expect(banner).toHaveTextContent("Messages are delayed.")
    expect(banner).toHaveTextContent("Uploads are delayed.")
    act(() => setCachedWsConfig("us", { region: "us-east-1", wsUrl: "wss://edge.example/ws" }))
    expect(banner).toHaveTextContent("US East (Virginia): Uploads are delayed.")
    expect(banner).not.toHaveTextContent("Messages are delayed.")
    expect(fetchStatus).toHaveBeenCalledTimes(1)

    await act(() => queryClient.refetchQueries())
    await waitFor(() => expect(banner).toHaveTextContent(message))
    expect(banner).not.toHaveTextContent("Uploads are delayed.")
    await act(() => queryClient.refetchQueries())
    await waitFor(() => expect(banner).toHaveTextContent("Uploads are delayed."))

    await act(() => router.navigate("/workspaces"))
    expect(banner).toHaveTextContent("Messages are delayed.")
    expect(banner).toHaveTextContent("Uploads are delayed.")
    expect(screen.getByRole("textbox")).toBe(draft)
  })

  it("does not fetch when disabled", () => {
    const fetchStatus = vi.fn()
    vi.stubGlobal("fetch", fetchStatus)
    mountNotice(false)
    expect(fetchStatus).not.toHaveBeenCalled()
  })
})
