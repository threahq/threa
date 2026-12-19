import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { render, screen, userEvent } from "@/test"
import { AuthContext } from "@/auth"
import { LoginPage } from "./login"

describe("LoginPage", () => {
  it("should keep sign-in available and clear the notice when the session check succeeds", async () => {
    const login = vi.fn()
    const logout = vi.fn()
    const activateAccount = vi.fn()

    function AuthFixture() {
      const [error, setError] = useState<string | null>("Failed to fetch user")
      return (
        <AuthContext.Provider
          value={{
            user: null,
            activeWorkosUserId: null,
            loading: false,
            error,
            login,
            logout,
            activateAccount,
            refetch: async () => setError(null),
          }}
        >
          <LoginPage />
        </AuthContext.Provider>
      )
    }

    render(<AuthFixture />)

    expect(screen.getByRole("status")).toHaveTextContent(
      "Threa may be temporarily unavailable. Try again in a few minutes."
    )
    expect(screen.getByRole("button", { name: "Sign in with WorkOS" })).toBeEnabled()
    await userEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(screen.queryByRole("status")).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole("button", { name: "Sign in with WorkOS" }))
    expect(login).toHaveBeenCalledOnce()
  })
})
