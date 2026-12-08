import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { render, screen, userEvent, waitFor } from "@/test"
import * as clientModule from "@/api/client"
import { AddAccountPage } from "./add-account"

describe("AddAccountPage", () => {
  const originalLocation = window.location
  let assign: ReturnType<typeof vi.fn>

  beforeEach(() => {
    assign = vi.fn()
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...originalLocation, assign } as unknown as Location,
    })
  })

  afterEach(() => {
    Object.defineProperty(window, "location", { configurable: true, value: originalLocation })
    vi.restoreAllMocks()
  })

  it("should leave through a document navigation when the code verifies", async () => {
    vi.spyOn(clientModule.api, "post").mockImplementation(async (path: string) =>
      path === "/api/auth/magic/verify" ? { ok: true, redirectPath: "/w/ws_added" } : { ok: true }
    )
    render(
      <MemoryRouter initialEntries={["/add-account"]}>
        <Routes>
          <Route path="/add-account" element={<AddAccountPage />} />
          <Route path="/w/:workspaceId" element={<p>SPA workspace</p>} />
        </Routes>
      </MemoryRouter>
    )

    await userEvent.click(screen.getByRole("button", { name: "Continue with email code" }))
    await userEvent.type(screen.getByLabelText("Email"), "ada@example.com")
    await userEvent.click(screen.getByRole("button", { name: "Send code" }))
    const codeInput = await waitFor(() => {
      const input = document.querySelector<HTMLInputElement>("input[data-input-otp]")
      if (!input) throw new Error("code input not found")
      return input
    })
    await userEvent.type(codeInput, "123456")
    await userEvent.click(screen.getByRole("button", { name: "Verify" }))

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/w/ws_added"))
    expect(screen.queryByText("SPA workspace")).not.toBeInTheDocument()
  })
})
