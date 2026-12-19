import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { ServiceNotice } from "./service-notice"

const message =
  "Threa is experiencing an outage. Messages and workspaces may be unavailable. We’re working to restore service."

function mountNotice(enabled = true) {
  const queryClient = new QueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <ServiceNotice enabled={enabled}>
        <input aria-label="Message draft" />
      </ServiceNotice>
    </QueryClientProvider>
  )
  return queryClient
}

afterEach(() => {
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

    const queryClient = mountNotice()
    const draft = screen.getByRole("textbox", { name: "Message draft" })
    const refresh = () => act(() => queryClient.refetchQueries())

    await waitFor(() => expect(queryClient.getQueryData(["service-status"])).toBeNull())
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

  it("does not fetch when disabled", () => {
    const fetchStatus = vi.fn()
    vi.stubGlobal("fetch", fetchStatus)
    mountNotice(false)
    expect(fetchStatus).not.toHaveBeenCalled()
  })
})
